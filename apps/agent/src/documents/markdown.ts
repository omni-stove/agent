/** A run of text inside a block. */
export type MarkdownInline =
	| { type: "text"; text: string }
	| { type: "bold"; children: MarkdownInline[] }
	| { type: "italic"; children: MarkdownInline[] }
	| { type: "strikethrough"; children: MarkdownInline[] }
	| { type: "code"; text: string }
	| { type: "link"; url: string; children: MarkdownInline[] };

/** The alignment of a table column, from the colons of its delimiter row. */
export type MarkdownTableAlignment = "left" | "center" | "right" | null;

/** One item of a list. */
export interface MarkdownListItem {
	/** `true` / `false` for a checkbox (`[x]` / `[ ]`), `null` otherwise. */
	checked: boolean | null;
	/**
	 * The item's first paragraph; empty when the item starts with another block
	 * or has no text.
	 */
	content: MarkdownInline[];
	/** The blocks after the first paragraph, including nested lists. */
	children: MarkdownBlock[];
}

/**
 * A block of the document. Text that spans several source lines keeps the
 * line breaks as `\n` in its text runs; the writer decides whether they become
 * line breaks or spaces.
 */
export type MarkdownBlock =
	| { type: "heading"; level: 1 | 2 | 3; content: MarkdownInline[] }
	| { type: "paragraph"; content: MarkdownInline[] }
	| {
			type: "list";
			ordered: boolean;
			/** The number of the first item; `1` for an unordered list. */
			start: number;
			items: MarkdownListItem[];
	  }
	| { type: "code"; language: string | null; text: string }
	| { type: "quote"; children: MarkdownBlock[] }
	| { type: "divider" }
	| {
			type: "table";
			/** One per column. */
			align: MarkdownTableAlignment[];
			/** The header cells, one per column. */
			header: MarkdownInline[][];
			/** The body rows, each with exactly one cell per column. */
			rows: MarkdownInline[][][];
	  };

/**
 * Parses the Markdown that the conversation model writes into blocks, for the
 * Notion writer to turn into Notion blocks and the Google writer to turn into
 * HTML.
 *
 * Follows CommonMark and GFM for ATX and setext headings (levels 4 to 6 become
 * 3), paragraphs, bullet, ordered and checkbox lists with nesting, fenced code
 * blocks, block quotes, thematic breaks and pipe tables, and for bold, italic,
 * strikethrough, code spans, inline links and `<scheme:...>` autolinks. Any
 * other syntax (HTML, images, reference links, footnotes, indented code, ...)
 * is kept as its source text in a paragraph, so no content is lost.
 *
 * @param text The Markdown source; `\r\n` and `\r` line endings are accepted.
 * @returns The top-level blocks in document order; empty for blank input.
 */
export function parseMarkdown(text: string): MarkdownBlock[] {
	const lines = text.replace(/\r\n?/g, "\n").split("\n").map(expandLeadingTabs);
	return parseBlocks(lines);
}

/**
 * Parses inline Markdown (one line, or several joined with `\n`) into text
 * runs, with the same inline syntax as {@link parseMarkdown}. Used for text
 * that is not a whole document, such as a title.
 */
export function parseInline(text: string): MarkdownInline[] {
	return inline(text, true);
}

interface Parsed {
	block: MarkdownBlock;
	next: number;
}

const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const LIST_MARKER = /^( {0,3})([-*+]|\d{1,9}[.)])(?:( +)(.*))?$/;
const TASK = /^\[([ xX])\](?:[ \t]+(.*))?$/;
const DELIMITER_CELL = /^:?-+:?$/;

function expandLeadingTabs(line: string): string {
	const leading = line.match(/^[ \t]*/)?.[0] ?? "";
	if (!leading.includes("\t")) return line;
	let width = 0;
	for (const c of leading) {
		width = c === "\t" ? width + 4 - (width % 4) : width + 1;
	}
	return " ".repeat(width) + line.slice(leading.length);
}

function isBlank(line: string): boolean {
	return line.trim() === "";
}

function indentOf(line: string): number {
	return line.length - line.replace(/^ +/, "").length;
}

function parseBlocks(lines: string[]): MarkdownBlock[] {
	const blocks: MarkdownBlock[] = [];
	let i = 0;
	while (i < lines.length) {
		if (isBlank(lines[i])) {
			i++;
			continue;
		}
		const parsed =
			readFence(lines, i) ??
			readAtxHeading(lines, i) ??
			readThematicBreak(lines, i) ??
			readQuote(lines, i) ??
			readList(lines, i) ??
			readTable(lines, i) ??
			readParagraph(lines, i);
		blocks.push(parsed.block);
		i = parsed.next;
	}
	return blocks;
}

/**
 * Returns whether line `i` starts a block that ends a paragraph above it
 * without a blank line.
 */
function interruptsParagraph(lines: string[], i: number): boolean {
	const line = lines[i];
	if (
		fenceOpen(line) !== null ||
		ATX_HEADING.test(line) ||
		THEMATIC_BREAK.test(line) ||
		QUOTE.test(line) ||
		isTableStart(lines, i)
	) {
		return true;
	}
	const marker = listMarker(line);
	// As in CommonMark, so that prose wrapped at a number (`2024. was ...`) or
	// at a lone hyphen stays in its paragraph.
	return (
		marker !== null &&
		marker.content.trim() !== "" &&
		(!marker.ordered || marker.start === 1)
	);
}

function fenceOpen(
	line: string,
): { indent: number; fence: string; info: string } | null {
	const match = FENCE_OPEN.exec(line);
	if (match === null) return null;
	const [, indent, fence, info] = match;
	// A backtick in the info string makes the line an inline code span instead.
	if (fence[0] === "`" && info.includes("`")) return null;
	return { indent: indent.length, fence, info };
}

function readFence(lines: string[], i: number): Parsed | null {
	const open = fenceOpen(lines[i]);
	if (open === null) return null;
	const body: string[] = [];
	let j = i + 1;
	// An unclosed fence runs to the end of its container, as in CommonMark.
	for (; j < lines.length; j++) {
		const line = lines[j];
		const close = FENCE_CLOSE.exec(line);
		if (
			close !== null &&
			close[1][0] === open.fence[0] &&
			close[1].length >= open.fence.length
		) {
			j++;
			break;
		}
		body.push(line.slice(Math.min(open.indent, indentOf(line))));
	}
	const language = open.info.trim().split(/\s+/)[0];
	return {
		block: {
			type: "code",
			language: language === "" ? null : language,
			text: body.join("\n"),
		},
		next: j,
	};
}

function readAtxHeading(lines: string[], i: number): Parsed | null {
	const match = ATX_HEADING.exec(lines[i]);
	if (match === null) return null;
	const text = (match[2] ?? "")
		.trim()
		.replace(/(?:^|[ \t]+)#+[ \t]*$/, "")
		.trim();
	return {
		block: {
			type: "heading",
			level: headingLevel(match[1].length),
			content: parseInline(text),
		},
		next: i + 1,
	};
}

/** Notion has only three heading levels, so deeper headings share the third. */
function headingLevel(hashes: number): 1 | 2 | 3 {
	return hashes === 1 ? 1 : hashes === 2 ? 2 : 3;
}

function readThematicBreak(lines: string[], i: number): Parsed | null {
	if (!THEMATIC_BREAK.test(lines[i])) return null;
	return { block: { type: "divider" }, next: i + 1 };
}

/**
 * Returns whether a line can be followed by a lazy continuation line, which
 * only a paragraph's text can.
 */
function endsParagraphText(line: string | undefined): boolean {
	return (
		line !== undefined &&
		!isBlank(line) &&
		!ATX_HEADING.test(line) &&
		!THEMATIC_BREAK.test(line) &&
		fenceOpen(line) === null &&
		!FENCE_CLOSE.test(line)
	);
}

function readQuote(lines: string[], i: number): Parsed | null {
	if (!QUOTE.test(lines[i])) return null;
	const inner: string[] = [];
	let j = i;
	for (; j < lines.length; j++) {
		const line = lines[j];
		const match = QUOTE.exec(line);
		if (match !== null) {
			inner.push(match[1]);
		} else if (
			!isBlank(line) &&
			endsParagraphText(inner[inner.length - 1]) &&
			!interruptsParagraph(lines, j) &&
			listMarker(line) === null
		) {
			inner.push(line);
		} else {
			break;
		}
	}
	return { block: { type: "quote", children: parseBlocks(inner) }, next: j };
}

interface ListMarker {
	indent: number;
	ordered: boolean;
	/**
	 * The delimiter of an ordered item, or `bullet` for every bullet character,
	 * so that a list whose bullets change mid-way stays one list.
	 */
	kind: string;
	start: number;
	/** The column where the content starts; lines this deep are the item's. */
	contentIndent: number;
	content: string;
}

function listMarker(line: string): ListMarker | null {
	if (THEMATIC_BREAK.test(line)) return null;
	const match = LIST_MARKER.exec(line);
	if (match === null) return null;
	const [, indent, marker, spaces = "", rest = ""] = match;
	const ordered = /^\d/.test(marker);
	const base = indent.length + marker.length;
	let contentIndent = base + spaces.length;
	let content = rest;
	if (rest === "") {
		contentIndent = base + 1;
	} else if (spaces.length >= 5) {
		contentIndent = base + 1;
		content = " ".repeat(spaces.length - 1) + rest;
	}
	return {
		indent: indent.length,
		ordered,
		kind: ordered ? marker[marker.length - 1] : "bullet",
		start: ordered ? Number.parseInt(marker, 10) : 1,
		contentIndent,
		content,
	};
}

function readList(lines: string[], i: number): Parsed | null {
	const first = listMarker(lines[i]);
	if (first === null) return null;
	const items: MarkdownListItem[] = [];
	let j = i;
	while (j < lines.length) {
		const marker = listMarker(lines[j]);
		if (marker === null || marker.kind !== first.kind) break;
		const itemLines = [marker.content];
		let k = j + 1;
		// The column a shallow nested marker was taken from; the lines that
		// follow it are relative to that column, not to this item's content.
		let shift: number | null = null;
		while (k < lines.length) {
			const line = lines[k];
			if (isBlank(line)) {
				let n = k + 1;
				while (n < lines.length && isBlank(lines[n])) n++;
				if (n < lines.length) {
					const nextIndent = indentOf(lines[n]);
					if (nextIndent >= marker.contentIndent) {
						for (; k < n; k++) itemLines.push("");
						continue;
					}
					if (nextIndent > marker.indent && listMarker(lines[n]) !== null) {
						for (; k < n; k++) itemLines.push("");
						itemLines.push(lines[n].slice(nextIndent));
						shift = nextIndent;
						k = n + 1;
						continue;
					}
				}
				break;
			}
			const indent = indentOf(line);
			if (indent >= marker.contentIndent) {
				itemLines.push(line.slice(shift ?? marker.contentIndent));
			} else if (indent > marker.indent && listMarker(line) !== null) {
				// Models often nest under `1. ` with two spaces, short of its content
				// column. CommonMark would end the ordered list there and restart its
				// numbering, so any deeper marker nests instead.
				itemLines.push(line.slice(indent));
				shift = indent;
			} else if (
				endsParagraphText(itemLines[itemLines.length - 1]) &&
				!interruptsParagraph(lines, k) &&
				listMarker(line) === null
			) {
				itemLines.push(line.trimStart());
			} else {
				break;
			}
			k++;
		}
		items.push(listItem(itemLines));
		j = k;
		let n = j;
		while (n < lines.length && isBlank(lines[n])) n++;
		const next = n < lines.length ? listMarker(lines[n]) : null;
		if (next === null || next.kind !== first.kind) break;
		j = n;
	}
	return {
		block: {
			type: "list",
			ordered: first.ordered,
			start: first.start,
			items,
		},
		next: j,
	};
}

function listItem(lines: string[]): MarkdownListItem {
	let checked: boolean | null = null;
	let itemLines = lines;
	const task = TASK.exec(lines[0]);
	if (task !== null) {
		checked = task[1] !== " ";
		itemLines = [task[2] ?? "", ...lines.slice(1)];
	}
	const blocks = parseBlocks(itemLines);
	const head = blocks[0];
	if (head?.type === "paragraph") {
		return { checked, content: head.content, children: blocks.slice(1) };
	}
	return { checked, content: [], children: blocks };
}

function hasPipe(line: string): boolean {
	return /(?:^|[^\\])\|/.test(line);
}

/**
 * Splits a table row into its trimmed cells, with `\|` unescaped as GFM does
 * before inline parsing (so it is a `|` inside code spans too).
 */
function splitRow(line: string): string[] {
	let row = line.trim();
	if (row.startsWith("|")) row = row.slice(1);
	if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
	const cells: string[] = [];
	let cell = "";
	for (let i = 0; i < row.length; i++) {
		const c = row[i];
		if (c === "\\" && row[i + 1] === "|") {
			cell += "|";
			i++;
		} else if (c === "|") {
			cells.push(cell.trim());
			cell = "";
		} else {
			cell += c;
		}
	}
	cells.push(cell.trim());
	return cells;
}

function isTableStart(lines: string[], i: number): boolean {
	const header = lines[i];
	const delimiter = lines[i + 1];
	if (
		delimiter === undefined ||
		indentOf(header) > 3 ||
		!hasPipe(header) ||
		!hasPipe(delimiter)
	) {
		return false;
	}
	const cells = splitRow(delimiter);
	return (
		cells.every((cell) => DELIMITER_CELL.test(cell)) &&
		splitRow(header).length === cells.length
	);
}

function alignment(cell: string): MarkdownTableAlignment {
	const left = cell.startsWith(":");
	const right = cell.endsWith(":");
	if (left && right) return "center";
	return left ? "left" : right ? "right" : null;
}

function readTable(lines: string[], i: number): Parsed | null {
	if (!isTableStart(lines, i)) return null;
	const align = splitRow(lines[i + 1]).map(alignment);
	const header = splitRow(lines[i]).map((cell) => parseInline(cell));
	const rows: MarkdownInline[][][] = [];
	let j = i + 2;
	for (; j < lines.length; j++) {
		if (isBlank(lines[j]) || interruptsParagraph(lines, j)) break;
		const cells = splitRow(lines[j]);
		rows.push(align.map((_, column) => parseInline(cells[column] ?? "")));
	}
	return { block: { type: "table", align, header, rows }, next: j };
}

function readParagraph(lines: string[], i: number): Parsed {
	const text = [lines[i].trim()];
	let j = i + 1;
	for (; j < lines.length; j++) {
		const line = lines[j];
		if (isBlank(line)) break;
		const underline = SETEXT_UNDERLINE.exec(line);
		if (underline !== null) {
			return {
				block: {
					type: "heading",
					level: underline[1][0] === "=" ? 1 : 2,
					content: parseInline(text.join("\n")),
				},
				next: j + 1,
			};
		}
		if (interruptsParagraph(lines, j)) break;
		text.push(line.trim());
	}
	return {
		block: { type: "paragraph", content: parseInline(text.join("\n")) },
		next: j,
	};
}

interface Delimiter {
	kind: "delimiter";
	char: "*" | "_" | "~";
	/** The characters of the run not yet used by a match. */
	count: number;
	/** The length of the run as written, for CommonMark's rule of three. */
	length: number;
	canOpen: boolean;
	canClose: boolean;
}

type Piece = { kind: "node"; node: MarkdownInline } | Delimiter;

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const ESCAPED = /\\([!-/:-@[-`{-~])/g;
const AUTOLINK = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/;

function inline(text: string, allowLinks: boolean): MarkdownInline[] {
	const pieces: Piece[] = [];
	let buffer = "";
	const flush = () => {
		if (buffer !== "") {
			pieces.push({ kind: "node", node: { type: "text", text: buffer } });
		}
		buffer = "";
	};
	const push = (node: MarkdownInline) => {
		flush();
		pieces.push({ kind: "node", node });
	};
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (c === "\\") {
			const next = text[i + 1] ?? "";
			if (next === "\n" || ASCII_PUNCTUATION.test(next)) {
				buffer += next;
				i += 2;
			} else {
				buffer += c;
				i++;
			}
			continue;
		}
		if (c === "`") {
			const run = runLength(text, i, "`");
			const close = backtickClose(text, i + run, run);
			if (close === -1) {
				buffer += text.slice(i, i + run);
				i += run;
			} else {
				push({ type: "code", text: codeSpan(text.slice(i + run, close)) });
				i = close + run;
			}
			continue;
		}
		if (c === "*" || c === "_" || c === "~") {
			const run = runLength(text, i, c);
			flush();
			pieces.push(delimiter(text, i, run, c));
			i += run;
			continue;
		}
		if (c === "<" && allowLinks) {
			const autolink = AUTOLINK.exec(text.slice(i));
			if (autolink !== null) {
				const url = autolink[1];
				push({ type: "link", url, children: [{ type: "text", text: url }] });
				i += autolink[0].length;
				continue;
			}
		}
		if (c === "!" && text[i + 1] === "[") {
			// Neither writer embeds images, so an image stays as its source rather
			// than becoming a link.
			const image = link(text, i + 1);
			if (image !== null) {
				buffer += text.slice(i, image.end);
				i = image.end;
				continue;
			}
		}
		if (c === "[" && allowLinks) {
			const found = link(text, i);
			if (found !== null) {
				const children = inline(found.label, false);
				push({ type: "link", url: found.url, children });
				i = found.end;
				continue;
			}
		}
		buffer += c;
		i++;
	}
	flush();
	return toInlines(resolveEmphasis(pieces));
}

function runLength(text: string, start: number, char: string): number {
	let end = start;
	while (text[end] === char) end++;
	return end - start;
}

/**
 * Returns the index of the next backtick run of exactly `length` at or after
 * `from`, or -1.
 */
function backtickClose(text: string, from: number, length: number): number {
	let i = from;
	while (i < text.length) {
		if (text[i] === "`") {
			const run = runLength(text, i, "`");
			if (run === length) return i;
			i += run;
		} else {
			i++;
		}
	}
	return -1;
}

function codeSpan(raw: string): string {
	const text = raw.replace(/\n/g, " ");
	const padded =
		text.length >= 2 &&
		text.startsWith(" ") &&
		text.endsWith(" ") &&
		text.trim() !== "";
	return padded ? text.slice(1, -1) : text;
}

/**
 * Parses an inline link `[label](destination "title")` whose `[` is at
 * `start`. The title is dropped, since neither writer has a place for it.
 */
function link(
	text: string,
	start: number,
): { label: string; url: string; end: number } | null {
	let depth = 0;
	let i = start;
	for (; i < text.length; i++) {
		const c = text[i];
		if (c === "\\") {
			i++;
		} else if (c === "`") {
			const run = runLength(text, i, "`");
			const close = backtickClose(text, i + run, run);
			i = (close === -1 ? i : close) + run - 1;
		} else if (c === "[") {
			depth++;
		} else if (c === "]") {
			depth--;
			if (depth === 0) break;
		}
	}
	if (i >= text.length || text[i + 1] !== "(") return null;
	const label = text.slice(start + 1, i);
	let j = skipSpaces(text, i + 2);
	let url: string;
	if (text[j] === "<") {
		const close = text.indexOf(">", j);
		if (close === -1) return null;
		url = text.slice(j + 1, close);
		if (/[<\n]/.test(url)) return null;
		j = close + 1;
	} else {
		let parens = 0;
		const from = j;
		for (; j < text.length; j++) {
			const c = text[j];
			if (c === "\\" && ASCII_PUNCTUATION.test(text[j + 1] ?? "")) {
				j++;
			} else if (c === "(") {
				parens++;
			} else if (c === ")") {
				if (parens === 0) break;
				parens--;
			} else if (/\s/.test(c)) {
				break;
			}
		}
		url = text.slice(from, j);
	}
	const afterUrl = j;
	j = skipSpaces(text, j);
	const quote = text[j];
	if (j > afterUrl && (quote === '"' || quote === "'" || quote === "(")) {
		const closing = quote === "(" ? ")" : quote;
		let k = j + 1;
		for (; k < text.length && text[k] !== closing; k++) {
			if (text[k] === "\\") k++;
		}
		if (k >= text.length) return null;
		j = skipSpaces(text, k + 1);
	}
	if (text[j] !== ")") return null;
	url = url.replace(ESCAPED, "$1");
	// Notion rejects a link without a URL, and an empty `href` is no link to a
	// reader either.
	if (url === "") return null;
	return { label, url, end: j + 1 };
}

function skipSpaces(text: string, from: number): number {
	let i = from;
	while (i < text.length && /[ \t\n]/.test(text[i])) i++;
	return i;
}

function charBefore(text: string, index: number): string {
	if (index === 0) return "";
	const low = text.charCodeAt(index - 1);
	const surrogate = low >= 0xdc00 && low <= 0xdfff && index >= 2;
	return text.slice(surrogate ? index - 2 : index - 1, index);
}

function charAfter(text: string, index: number): string {
	const code = text.codePointAt(index);
	return code === undefined ? "" : String.fromCodePoint(code);
}

function isWhitespace(c: string): boolean {
	return c === "" || /^\s$/u.test(c);
}

function isPunctuation(c: string): boolean {
	return /^[\p{P}\p{S}]$/u.test(c);
}

const CJK =
	/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]$/u;

function delimiter(
	text: string,
	start: number,
	length: number,
	char: "*" | "_" | "~",
): Delimiter {
	const before = charBefore(text, start);
	const after = charAfter(text, start + length);
	// CommonMark does not open `**「引用」**です`, because `「` is punctuation
	// after a letter, and Japanese has no space to put between them. A CJK
	// neighbour counts like a space, as in the markdown-cjk-friendly proposal.
	const leftFlanking =
		!isWhitespace(after) &&
		(!isPunctuation(after) ||
			isWhitespace(before) ||
			isPunctuation(before) ||
			CJK.test(before));
	const rightFlanking =
		!isWhitespace(before) &&
		(!isPunctuation(before) ||
			isWhitespace(after) ||
			isPunctuation(after) ||
			CJK.test(after));
	let canOpen = leftFlanking;
	let canClose = rightFlanking;
	if (char === "_") {
		canOpen = leftFlanking && (!rightFlanking || isPunctuation(before));
		canClose = rightFlanking && (!leftFlanking || isPunctuation(after));
	} else if (char === "~" && length > 2) {
		canOpen = false;
		canClose = false;
	}
	return { kind: "delimiter", char, count: length, length, canOpen, canClose };
}

function canMatch(opener: Delimiter, closer: Delimiter): boolean {
	if (opener.char !== closer.char) return false;
	if (opener.char === "~") return opener.count === closer.count;
	return !(
		(opener.canClose || closer.canOpen) &&
		(opener.length + closer.length) % 3 === 0 &&
		!(opener.length % 3 === 0 && closer.length % 3 === 0)
	);
}

/**
 * Pairs the delimiter runs into bold, italic and strikethrough with
 * CommonMark's "process emphasis" procedure.
 */
function resolveEmphasis(pieces: Piece[]): Piece[] {
	let c = 0;
	while (c < pieces.length) {
		const closer = pieces[c];
		if (closer.kind !== "delimiter" || !closer.canClose || closer.count === 0) {
			c++;
			continue;
		}
		let o = c - 1;
		for (; o >= 0; o--) {
			const piece = pieces[o];
			if (
				piece.kind === "delimiter" &&
				piece.canOpen &&
				piece.count > 0 &&
				canMatch(piece, closer)
			) {
				break;
			}
		}
		const opener = pieces[o];
		if (opener === undefined || opener.kind !== "delimiter") {
			c++;
			continue;
		}
		const use =
			closer.char === "~"
				? closer.count
				: opener.count >= 2 && closer.count >= 2
					? 2
					: 1;
		const type =
			closer.char === "~" ? "strikethrough" : use === 2 ? "bold" : "italic";
		const children = toInlines(pieces.slice(o + 1, c));
		opener.count -= use;
		closer.count -= use;
		pieces.splice(o + 1, c - o - 1, {
			kind: "node",
			node: { type, children },
		});
		c = o + 2;
		if (opener.count === 0) {
			pieces.splice(o, 1);
			c--;
		}
		if (closer.count === 0) pieces.splice(c, 1);
	}
	return pieces;
}

/** Turns unmatched delimiters back into text and merges adjacent text runs. */
function toInlines(pieces: Piece[]): MarkdownInline[] {
	const result: MarkdownInline[] = [];
	for (const piece of pieces) {
		const node: MarkdownInline =
			piece.kind === "node"
				? piece.node
				: { type: "text", text: piece.char.repeat(piece.count) };
		if (node.type === "text" && node.text === "") continue;
		const last = result[result.length - 1];
		if (node.type === "text" && last?.type === "text") {
			result[result.length - 1] = { type: "text", text: last.text + node.text };
		} else {
			result.push(node);
		}
	}
	return result;
}
