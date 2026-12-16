import type { Locale } from "../i18n/locale";
import { type ReferenceWords, referenceWords } from "./messages";
import { ReferenceReadError, type ReferenceSnapshot } from "./types";

/** The longest text {@link readableReference} gives the model, in UTF-16 code units. */
export const MAX_READABLE_LENGTH = 50_000;
// The Messages API refuses an image over 5MB once base64-encoded, or wider or taller than 8000 pixels.
const MAX_IMAGE_BASE64_LENGTH = 5 * 1024 * 1024;
const MAX_IMAGE_SIDE = 8000;
const IMAGE_TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
]);
const TEXT_TYPES = new Set([
	"application/json",
	"application/xml",
	"application/yaml",
	"application/x-yaml",
	"application/javascript",
	"application/sql",
]);

/** The image types the Messages API reads. */
export type ReadableImageType =
	| "image/png"
	| "image/jpeg"
	| "image/gif"
	| "image/webp";

/** A material in the form the conversation model reads it: text, a PDF or an image. */
export type ReadableReference =
	| {
			kind: "text";
			text: string;
			/** `true` when the source or {@link MAX_READABLE_LENGTH} cut the material short. */
			truncated: boolean;
	  }
	| { kind: "pdf"; data: Uint8Array }
	| { kind: "image"; mediaType: ReadableImageType; data: Uint8Array };

/**
 * Turns a snapshot read by a `ReferenceReader` into what the conversation model can read, for a material read
 * without a request (`fetch_reference` in a thread with no parent issue).
 *
 * Notion pages and databases become Markdown, Google Sheets become each sheet's cell values as tab-separated
 * lines under its title, and other text (Google Docs' and Sentry's Markdown, Slack's JSON, text files) is given
 * as it is. Text longer than `maxLength` ({@link MAX_READABLE_LENGTH} by default) is cut there. PDFs (Google Slides, PDF files on Drive) and images
 * (Figma frames, images on Drive) are returned as their bytes for a document or image block.
 *
 * @param locale The language of the reasons it throws.
 * @throws {ReferenceReadError} When the snapshot is of a kind the model cannot read (a Word or Excel file on
 *   Drive), or is an image larger than the Messages API takes.
 * @feature fetch_reference
 */
export function readableReference(
	snapshot: ReferenceSnapshot,
	locale: Locale,
	maxLength = MAX_READABLE_LENGTH,
): ReadableReference {
	const words = referenceWords(locale);
	const type = mediaTypeOf(snapshot.contentType);
	if (type === "application/pdf" && snapshot.body instanceof Uint8Array) {
		return { kind: "pdf", data: snapshot.body };
	}
	if (IMAGE_TYPES.has(type) && snapshot.body instanceof Uint8Array) {
		checkImage(snapshot.body, type, words);
		return {
			kind: "image",
			mediaType: type as ReadableImageType,
			data: snapshot.body,
		};
	}
	if (!isText(type)) {
		throw new ReferenceReadError(
			words.readable.unsupportedType(snapshot.contentType),
		);
	}
	const body =
		typeof snapshot.body === "string"
			? snapshot.body
			: new TextDecoder().decode(snapshot.body);
	const rendered =
		type === "application/json"
			? renderJson(body)
			: { text: body, truncated: false };
	return cut(rendered.text, rendered.truncated, maxLength);
}

function mediaTypeOf(contentType: string): string {
	return (contentType.split(";")[0] ?? "").trim().toLowerCase();
}

function isText(type: string): boolean {
	return (
		type.startsWith("text/") ||
		TEXT_TYPES.has(type) ||
		type.endsWith("+json") ||
		type.endsWith("+xml")
	);
}

function checkImage(
	data: Uint8Array,
	type: string,
	words: ReferenceWords,
): void {
	if (Math.ceil(data.byteLength / 3) * 4 > MAX_IMAGE_BASE64_LENGTH) {
		throw new ReferenceReadError(words.readable.imageTooLarge);
	}
	const size = type === "image/png" ? pngSize(data) : null;
	if (
		size !== null &&
		(size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE)
	) {
		throw new ReferenceReadError(words.readable.imageTooWide);
	}
}

/** Reads a PNG's width and height from its IHDR chunk, or `null` when the bytes are not a PNG. */
function pngSize(data: Uint8Array): { width: number; height: number } | null {
	const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	if (
		data.byteLength < 24 ||
		signature.some((byte, index) => data[index] !== byte)
	) {
		return null;
	}
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	return { width: view.getUint32(16), height: view.getUint32(20) };
}

function cut(
	text: string,
	truncated: boolean,
	maxLength: number,
): ReadableReference {
	if (text.length <= maxLength) {
		return { kind: "text", text, truncated };
	}
	let end = maxLength;
	const last = text.charCodeAt(end - 1);
	// Cutting between the halves of a surrogate pair would leave a lone half, which is not valid text.
	if (last >= 0xd800 && last <= 0xdbff) {
		end--;
	}
	return { kind: "text", text: text.slice(0, end), truncated: true };
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function arrayOf(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function stringOf(value: unknown): string {
	return typeof value === "string" ? value : "";
}

/**
 * Renders the JSON snapshots that have a readable form (a Notion page or database, a Google Sheets file), and
 * gives any other JSON (a Slack thread) as it is.
 */
function renderJson(body: string): { text: string; truncated: boolean } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return { text: body, truncated: false };
	}
	if (!isObject(parsed)) {
		return { text: body, truncated: false };
	}
	const truncated = parsed.truncated === true;
	if (isObject(parsed.page) && Array.isArray(parsed.blocks)) {
		return { text: notionPageMarkdown(parsed.blocks), truncated };
	}
	if (isObject(parsed.database) && Array.isArray(parsed.rows)) {
		return {
			text: notionDatabaseMarkdown(parsed.database, parsed.rows),
			truncated,
		};
	}
	if (typeof parsed.title === "string" && Array.isArray(parsed.sheets)) {
		return { text: sheetsText(parsed.sheets), truncated: false };
	}
	return { text: body, truncated: false };
}

/** Renders Notion rich text as inline Markdown, keeping its links, code and emphasis. */
function richText(value: unknown): string {
	return arrayOf(value)
		.map((part) => {
			if (!isObject(part)) {
				return "";
			}
			const text = stringOf(part.plain_text);
			if (text.trim() === "") {
				return text;
			}
			const annotations = isObject(part.annotations) ? part.annotations : {};
			let out = annotations.code === true ? `\`${text}\`` : text;
			if (annotations.bold === true) {
				out = `**${out}**`;
			}
			if (annotations.italic === true) {
				out = `*${out}*`;
			}
			if (annotations.strikethrough === true) {
				out = `~~${out}~~`;
			}
			const href = stringOf(part.href);
			return href === "" ? out : `[${out}](${href})`;
		})
		.join("");
}

function plainText(value: unknown): string {
	return arrayOf(value)
		.map((part) => (isObject(part) ? stringOf(part.plain_text) : ""))
		.join("");
}

function notionPageMarkdown(blocks: unknown[]): string {
	const lines: string[] = [];
	renderBlocks(blocks, "", lines);
	return lines.join("\n");
}

/**
 * Appends `text` to `lines`, the first line after `indent` and `marker`, and the following lines after `indent`
 * and `continuation`, so that a multi-line block stays inside its list item or quote.
 */
function pushBlock(
	lines: string[],
	indent: string,
	marker: string,
	text: string,
	continuation = " ".repeat(marker.length),
): void {
	const [first = "", ...rest] = text.split("\n");
	lines.push(`${indent}${marker}${first}`.trimEnd());
	for (const line of rest) {
		lines.push(`${indent}${continuation}${line}`.trimEnd());
	}
}

function renderBlocks(
	blocks: unknown[],
	indent: string,
	lines: string[],
): void {
	let number = 0;
	for (const block of blocks) {
		if (!isObject(block)) {
			continue;
		}
		const type = stringOf(block.type);
		const data = isObject(block[type]) ? (block[type] as Json) : {};
		const children = arrayOf(block.children);
		const text = richText(data.rich_text);
		number = type === "numbered_list_item" ? number + 1 : 0;
		let childIndent = indent;
		switch (type) {
			case "paragraph":
				pushBlock(lines, indent, "", text);
				break;
			case "heading_1":
			case "heading_2":
			case "heading_3":
				pushBlock(lines, indent, `${"#".repeat(Number(type.at(-1)))} `, text);
				break;
			case "bulleted_list_item":
			case "toggle":
				pushBlock(lines, indent, "- ", text);
				childIndent = `${indent}  `;
				break;
			case "numbered_list_item":
				pushBlock(lines, indent, `${number}. `, text);
				childIndent = `${indent}   `;
				break;
			case "to_do":
				pushBlock(
					lines,
					indent,
					data.checked === true ? "- [x] " : "- [ ] ",
					text,
				);
				childIndent = `${indent}  `;
				break;
			case "quote":
				pushBlock(lines, indent, "> ", text, "> ");
				break;
			case "callout": {
				const icon = isObject(data.icon) ? stringOf(data.icon.emoji) : "";
				pushBlock(
					lines,
					indent,
					"> ",
					icon === "" ? text : `${icon} ${text}`,
					"> ",
				);
				break;
			}
			case "code":
				lines.push(`${indent}\`\`\`${stringOf(data.language)}`);
				pushBlock(lines, indent, "", plainText(data.rich_text));
				lines.push(`${indent}\`\`\``);
				break;
			case "equation":
				lines.push(`${indent}$$ ${stringOf(data.expression)} $$`);
				break;
			case "divider":
				lines.push(`${indent}---`);
				break;
			case "child_page":
			case "child_database":
				lines.push(`${indent}- ${stringOf(data.title)}`);
				break;
			case "image":
			case "file":
			case "pdf":
			case "video":
			case "audio": {
				const url = fileUrl(data);
				const caption = richText(data.caption) || stringOf(data.name) || type;
				lines.push(
					url === "" ? `${indent}${caption}` : `${indent}[${caption}](${url})`,
				);
				break;
			}
			case "bookmark":
			case "embed":
			case "link_preview": {
				const url = stringOf(data.url);
				const caption = richText(data.caption);
				lines.push(
					caption === ""
						? `${indent}<${url}>`
						: `${indent}[${caption}](${url})`,
				);
				break;
			}
			case "table":
				renderTable(children, indent, lines);
				continue;
			default:
				// Containers (columns, synced blocks) have no text of their own, only children.
				if (text !== "") {
					pushBlock(lines, indent, "", text);
				}
		}
		renderBlocks(children, childIndent, lines);
	}
}

function fileUrl(data: Json): string {
	for (const key of ["external", "file"]) {
		const holder = data[key];
		if (isObject(holder) && typeof holder.url === "string") {
			return holder.url;
		}
	}
	return "";
}

function tableCell(text: string): string {
	return text.replaceAll("|", "\\|").replaceAll(/\s*\n\s*/g, " ");
}

function tableLines(rows: string[][], indent: string): string[] {
	const width = Math.max(0, ...rows.map((row) => row.length));
	if (width === 0) {
		return [];
	}
	const line = (cells: string[]) =>
		`${indent}| ${Array.from({ length: width }, (_, index) => tableCell(cells[index] ?? "")).join(" | ")} |`;
	const [header = [], ...body] = rows;
	return [
		line(header),
		`${indent}|${" --- |".repeat(width)}`,
		...body.map(line),
	];
}

function renderTable(rows: unknown[], indent: string, lines: string[]): void {
	const cells = rows.filter(isObject).map((row) => {
		const data = isObject(row.table_row) ? row.table_row : {};
		return arrayOf(data.cells).map(richText);
	});
	lines.push(...tableLines(cells, indent));
}

/** Renders a Notion database as one Markdown table, its title property first and the others in schema order. */
function notionDatabaseMarkdown(database: Json, rows: unknown[]): string {
	const schema = isObject(database.properties) ? database.properties : {};
	const names = Object.keys(schema).sort(
		(a, b) => Number(isTitle(schema[b])) - Number(isTitle(schema[a])),
	);
	const table = rows.filter(isObject).map((row) => {
		const properties = isObject(row.properties) ? row.properties : {};
		return names.map((name) => propertyText(properties[name]));
	});
	return tableLines([names, ...table], "").join("\n");
}

function isTitle(property: unknown): boolean {
	return isObject(property) && property.type === "title";
}

function nameOf(value: unknown): string {
	if (!isObject(value)) {
		return "";
	}
	return stringOf(value.name) || stringOf(value.id);
}

/** Renders the value of one property of a Notion database row as plain text. */
function propertyText(property: unknown): string {
	if (!isObject(property)) {
		return "";
	}
	const type = stringOf(property.type);
	const value = property[type];
	switch (type) {
		case "title":
		case "rich_text":
			return plainText(value);
		case "number":
			return typeof value === "number" ? String(value) : "";
		case "checkbox":
			return value === true ? "✓" : "";
		case "select":
		case "status":
		case "created_by":
		case "last_edited_by":
			return nameOf(value);
		case "multi_select":
		case "people":
			return arrayOf(value).map(nameOf).join(", ");
		case "files":
			return arrayOf(value)
				.map((file) => (isObject(file) ? stringOf(file.name) : ""))
				.join(", ");
		case "relation":
			return String(arrayOf(value).length);
		case "date":
			return dateText(value);
		case "unique_id":
			return isObject(value) && typeof value.number === "number"
				? `${stringOf(value.prefix) === "" ? "" : `${stringOf(value.prefix)}-`}${value.number}`
				: "";
		case "formula":
		case "rollup": {
			if (!isObject(value)) {
				return "";
			}
			const inner = stringOf(value.type);
			if (inner === "array") {
				return arrayOf(value.array).map(propertyText).join(", ");
			}
			if (inner === "date") {
				return dateText(value.date);
			}
			const result = value[inner];
			return result === null || result === undefined ? "" : String(result);
		}
		default:
			return typeof value === "string" ? value : "";
	}
}

function dateText(value: unknown): string {
	if (!isObject(value)) {
		return "";
	}
	const start = stringOf(value.start);
	const end = stringOf(value.end);
	return end === "" ? start : `${start} → ${end}`;
}

/** Renders each sheet as its title in a Markdown heading and its rows as tab-separated cells. */
function sheetsText(sheets: unknown[]): string {
	return sheets
		.filter(isObject)
		.map((sheet) => {
			const rows = arrayOf(sheet.values).map((row) =>
				arrayOf(row)
					.map((cell) =>
						cell === null || cell === undefined
							? ""
							: String(cell).replaceAll(/[\t\r\n]+/g, " "),
					)
					.join("\t")
					.trimEnd(),
			);
			return [`## ${stringOf(sheet.title)}`, ...rows].join("\n");
		})
		.join("\n\n");
}
