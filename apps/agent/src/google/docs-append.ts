import type {
	MarkdownBlock,
	MarkdownInline,
	MarkdownListItem,
} from "../documents/markdown";

/** The OAuth scope with which the Docs API edits the user's Google Docs files (`appendDocument`). */
export const DOCUMENTS_SCOPE = "https://www.googleapis.com/auth/documents";

const LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const CODE_FONT = "Roboto Mono";
const QUOTE_INDENT_PT = 36;
const DIVIDER = "――――――――――";
const TABLE_CELL_SEPARATOR = " | ";

/** The formatting of a run of text that Docs is told with `updateTextStyle`. */
interface RunStyle {
	bold?: true;
	italic?: true;
	strikethrough?: true;
	code?: true;
	link?: string;
}

interface Run {
	text: string;
	style: RunStyle;
}

/** A list a paragraph belongs to: paragraphs with the same `id` become one Docs list. */
interface ListRef {
	id: number;
	ordered: boolean;
	/** The nesting level from 0, told to Docs as leading tabs. */
	depth: number;
}

/** One paragraph to insert, as Docs will hold it. */
interface Paragraph {
	runs: Run[];
	heading: 1 | 2 | 3 | null;
	/** How many quotes the paragraph is inside. */
	quote: number;
	list: ListRef | null;
}

/** The shape of the document's body read before appending: `documents.get` with {@link DOCUMENT_FIELDS}. */
export interface DocumentEnd {
	/** The `endIndex` of the body's last structural element, which is always a paragraph. */
	endIndex: number;
	/** Whether that last paragraph holds nothing but its newline, so the addition can start in it. */
	lastParagraphEmpty: boolean;
}

/** The `fields` of `documents.get` read before appending: the title, the revision and where the body ends. */
export const DOCUMENT_FIELDS =
	"title,revisionId,body(content(startIndex,endIndex))";

/** `documents.get` with {@link DOCUMENT_FIELDS}, as far as it is read here. */
export interface DocumentShape {
	title?: string;
	/** The revision read, which the `batchUpdate` targets so that edits made meanwhile are merged. */
	revisionId?: string;
	body?: { content?: { startIndex?: number; endIndex?: number }[] };
}

/**
 * Returns where the body of `document` ends.
 *
 * @returns `null` when Docs answered no body to append to.
 */
export function documentEnd(document: DocumentShape): DocumentEnd | null {
	const last = document.body?.content?.at(-1);
	if (last?.endIndex === undefined || last.endIndex < 1) {
		return null;
	}
	return {
		endIndex: last.endIndex,
		lastParagraphEmpty: last.startIndex === last.endIndex - 1,
	};
}

/**
 * Returns the Docs API `batchUpdate` requests that add `blocks` at the end of a document's body, as new paragraphs
 * after what is there, leaving what is there as it is.
 *
 * The text is inserted before the body's final newline, so the new paragraphs would take on the style of the last
 * paragraph; their paragraph style, bullets and text style are reset first, then set from the Markdown: headings
 * (`HEADING_1`–`HEADING_3`), bullet and numbered lists with their nesting (☐ / ☑ before a checkbox's text), code
 * blocks in a monospace font, quotes indented, bold, italic, strikethrough, code spans and `http`, `https` and
 * `mailto` links. A table becomes one paragraph per row with its cells between `|`, its header row bold, and a
 * horizontal rule a line of dashes, since the API cannot insert either without knowing the indices it creates.
 *
 * The requests run in order in one `batchUpdate`, which Docs applies as a whole or not at all. Bullets are made last,
 * from the end backwards, because making them removes the leading tabs that tell the nesting and shifts what follows.
 *
 * @param blocks Parsed with `parseMarkdown`, with the origin line first when there is one.
 * @param end From {@link documentEnd}.
 * @returns No requests when `blocks` hold no paragraph.
 */
export function appendRequests(
	blocks: MarkdownBlock[],
	end: DocumentEnd,
): object[] {
	const paragraphs = new ParagraphBuilder().build(blocks);
	if (paragraphs.length === 0) {
		return [];
	}
	const insertAt = end.endIndex - 1;
	const lead = end.lastParagraphEmpty ? "" : "\n";
	const texts = paragraphs.map(paragraphText);
	const text = texts.join("\n");
	const start = insertAt + lead.length;
	const range = { startIndex: start, endIndex: start + text.length + 1 };
	const requests: object[] = [
		{ insertText: { location: { index: insertAt }, text: lead + text } },
		{
			updateParagraphStyle: {
				range,
				paragraphStyle: { namedStyleType: "NORMAL_TEXT" },
				fields: "namedStyleType,indentStart,indentFirstLine",
			},
		},
		{ deleteParagraphBullets: { range } },
	];
	if (text.length > 0) {
		requests.push({
			updateTextStyle: {
				range: { startIndex: start, endIndex: start + text.length },
				textStyle: {},
				fields:
					"bold,italic,strikethrough,underline,link,weightedFontFamily,backgroundColor,foregroundColor",
			},
		});
	}
	const lists = new Map<
		number,
		{ ordered: boolean; from: number; to: number }
	>();
	let at = start;
	for (const [index, paragraph] of paragraphs.entries()) {
		const length = texts[index].length;
		const paragraphRange = { startIndex: at, endIndex: at + length + 1 };
		if (paragraph.heading !== null) {
			requests.push({
				updateParagraphStyle: {
					range: paragraphRange,
					paragraphStyle: {
						namedStyleType: `HEADING_${paragraph.heading}`,
					},
					fields: "namedStyleType",
				},
			});
		}
		if (paragraph.quote > 0) {
			const indent = {
				magnitude: QUOTE_INDENT_PT * paragraph.quote,
				unit: "PT",
			};
			requests.push({
				updateParagraphStyle: {
					range: paragraphRange,
					paragraphStyle: { indentStart: indent, indentFirstLine: indent },
					fields: "indentStart,indentFirstLine",
				},
			});
		}
		let runAt = at + (paragraph.list?.depth ?? 0);
		for (const run of paragraph.runs) {
			const style = textStyle(run.style);
			if (style !== null && run.text.length > 0) {
				requests.push({
					updateTextStyle: {
						range: { startIndex: runAt, endIndex: runAt + run.text.length },
						...style,
					},
				});
			}
			runAt += run.text.length;
		}
		if (paragraph.list !== null) {
			const list = lists.get(paragraph.list.id);
			if (list === undefined) {
				lists.set(paragraph.list.id, {
					ordered: paragraph.list.ordered,
					from: at,
					to: at + length + 1,
				});
			} else {
				list.to = at + length + 1;
			}
		}
		at += length + 1;
	}
	const bullets = [...lists.values()].sort((a, b) => b.from - a.from);
	for (const list of bullets) {
		requests.push({
			createParagraphBullets: {
				range: { startIndex: list.from, endIndex: list.to },
				bulletPreset: list.ordered
					? "NUMBERED_DECIMAL_ALPHA_ROMAN"
					: "BULLET_DISC_CIRCLE_SQUARE",
			},
		});
	}
	return requests;
}

function paragraphText(paragraph: Paragraph): string {
	const tabs = "\t".repeat(paragraph.list?.depth ?? 0);
	return tabs + paragraph.runs.map((run) => run.text).join("");
}

/** The `textStyle` and `fields` of `updateTextStyle` for `style`, or `null` when it is plain text. */
function textStyle(
	style: RunStyle,
): { textStyle: Record<string, unknown>; fields: string } | null {
	const textStyle: Record<string, unknown> = {};
	const fields: string[] = [];
	if (style.bold) {
		textStyle.bold = true;
		fields.push("bold");
	}
	if (style.italic) {
		textStyle.italic = true;
		fields.push("italic");
	}
	if (style.strikethrough) {
		textStyle.strikethrough = true;
		fields.push("strikethrough");
	}
	if (style.code) {
		textStyle.weightedFontFamily = { fontFamily: CODE_FONT };
		fields.push("weightedFontFamily");
	}
	if (style.link !== undefined) {
		textStyle.link = { url: style.link };
		fields.push("link");
	}
	return fields.length === 0 ? null : { textStyle, fields: fields.join(",") };
}

/** Flattens Markdown blocks into the paragraphs Docs holds. */
class ParagraphBuilder {
	readonly #paragraphs: Paragraph[] = [];
	#lists = 0;

	build(blocks: MarkdownBlock[]): Paragraph[] {
		this.#blocks(blocks, 0);
		return this.#paragraphs;
	}

	#blocks(blocks: MarkdownBlock[], quote: number): void {
		for (const block of blocks) {
			this.#block(block, quote);
		}
	}

	#block(block: MarkdownBlock, quote: number): void {
		switch (block.type) {
			case "heading":
				this.#push(runs(block.content, {}, " "), quote, block.level, null);
				return;
			case "paragraph":
				// A paragraph's line breaks split it, as Docs has no line break that insertText takes reliably.
				for (const line of splitLines(runs(block.content, {}))) {
					this.#push(line, quote, null, null);
				}
				return;
			case "list":
				this.#list(block.items, block.ordered, quote, 0, ++this.#lists);
				return;
			case "code": {
				const lines = block.text === "" ? [""] : block.text.split("\n");
				for (const line of lines) {
					const code: Run[] =
						line === "" ? [] : [{ text: line, style: { code: true } }];
					this.#push(code, quote, null, null);
				}
				return;
			}
			case "quote":
				this.#blocks(block.children, quote + 1);
				return;
			case "divider":
				this.#push([{ text: DIVIDER, style: {} }], quote, null, null);
				return;
			case "table":
				this.#push(row(block.header, { bold: true }), quote, null, null);
				for (const cells of block.rows) {
					this.#push(row(cells, {}), quote, null, null);
				}
				return;
		}
	}

	/** Pushes the items of a list as bullet paragraphs, and returns the list ID the paragraphs after it continue. */
	#list(
		items: MarkdownListItem[],
		ordered: boolean,
		quote: number,
		depth: number,
		id: number,
	): number {
		let current = id;
		for (const item of items) {
			const box: Run[] =
				item.checked === null
					? []
					: [{ text: item.checked ? "☑ " : "☐ ", style: {} }];
			this.#push([...box, ...runs(item.content, {}, " ")], quote, null, {
				id: current,
				ordered,
				depth,
			});
			for (const child of item.children) {
				if (child.type === "list") {
					current = this.#list(
						child.items,
						ordered,
						quote,
						depth + 1,
						current,
					);
				} else {
					// A Docs list is one range of paragraphs, so a block between items ends it and the next items
					// start another.
					this.#block(child, quote);
					current = ++this.#lists;
				}
			}
		}
		return current;
	}

	#push(
		paragraphRuns: Run[],
		quote: number,
		heading: 1 | 2 | 3 | null,
		list: ListRef | null,
	): void {
		this.#paragraphs.push({ runs: paragraphRuns, heading, quote, list });
	}
}

function row(cells: MarkdownInline[][], style: RunStyle): Run[] {
	return cells.flatMap((cell, index) => [
		...(index === 0 ? [] : [{ text: TABLE_CELL_SEPARATOR, style }]),
		...runs(cell, style, " "),
	]);
}

/**
 * Turns inline Markdown into runs of text with their style. With `newline`, line breaks are replaced by it, for
 * text that must stay one paragraph.
 */
function runs(
	content: MarkdownInline[],
	style: RunStyle,
	newline?: string,
): Run[] {
	const out: Run[] = [];
	const walk = (inlines: MarkdownInline[], current: RunStyle) => {
		for (const inline of inlines) {
			switch (inline.type) {
				case "text":
					out.push({
						text:
							newline === undefined
								? inline.text
								: inline.text.replaceAll("\n", newline),
						style: current,
					});
					break;
				case "code":
					out.push({ text: inline.text, style: { ...current, code: true } });
					break;
				case "bold":
					walk(inline.children, { ...current, bold: true });
					break;
				case "italic":
					walk(inline.children, { ...current, italic: true });
					break;
				case "strikethrough":
					walk(inline.children, { ...current, strikethrough: true });
					break;
				case "link":
					walk(
						inline.children,
						isLinkable(inline.url)
							? { ...current, link: inline.url }
							: current,
					);
					break;
			}
		}
	};
	walk(content, style);
	return out.filter((run) => run.text !== "");
}

/** Splits runs at their line breaks into the runs of each line. */
function splitLines(all: Run[]): Run[][] {
	const lines: Run[][] = [[]];
	for (const run of all) {
		const [first, ...rest] = run.text.split("\n");
		if (first !== "") {
			lines[lines.length - 1].push({ text: first, style: run.style });
		}
		for (const part of rest) {
			lines.push(part === "" ? [] : [{ text: part, style: run.style }]);
		}
	}
	return lines;
}

function isLinkable(url: string): boolean {
	try {
		return LINK_SCHEMES.has(new URL(url).protocol);
	} catch {
		return false;
	}
}
