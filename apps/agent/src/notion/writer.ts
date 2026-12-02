import {
	type MarkdownBlock,
	type MarkdownInline,
	type MarkdownListItem,
	parseMarkdown,
} from "../documents/markdown";
import {
	type CreatedDocument,
	DocumentWriteError,
	type NotionPageWriter,
} from "../documents/types";
import { defaultLocale, type LocaleSource } from "../i18n/locale";
import type { ChatUser } from "../types";
import {
	NotionApi,
	NotionApiError,
	NotionInvalidResponseError,
	NotionUnreachableError,
	notionIdFromUrl,
} from "./api";

// Notion's request limits: a rich text array holds at most 100 items of at most 2000 characters, a children
// array at most 100 blocks, a request at most 1000 blocks and 500 KB.
const MAX_TEXT_LENGTH = 2000;
const MAX_RICH_TEXT_ITEMS = 100;
const MAX_CHILDREN = 100;
const MAX_BLOCKS_PER_REQUEST = 1000;
const MAX_REQUEST_BYTES = 400_000;
const MAX_LINK_LENGTH = 2000;
// Notion refuses a link it cannot open, and these are the schemes the model writes links with.
const LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

const NOT_SHARED =
	"Notion の integration に親のページかデータベースが共有されていません。親の「接続」に agent を追加してください";
const RATE_LIMITED =
	"Notion の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください";

/** The languages Notion's code block accepts; any other language is refused with a validation error. */
const CODE_LANGUAGES = new Set([
	"abap",
	"agda",
	"arduino",
	"assembly",
	"bash",
	"basic",
	"bnf",
	"c",
	"c#",
	"c++",
	"clojure",
	"coffeescript",
	"coq",
	"css",
	"dart",
	"dhall",
	"diff",
	"docker",
	"ebnf",
	"elixir",
	"elm",
	"erlang",
	"f#",
	"flow",
	"fortran",
	"gherkin",
	"glsl",
	"go",
	"graphql",
	"groovy",
	"haskell",
	"html",
	"idris",
	"java",
	"javascript",
	"json",
	"julia",
	"kotlin",
	"latex",
	"less",
	"lisp",
	"livescript",
	"llvm ir",
	"lua",
	"makefile",
	"markdown",
	"markup",
	"matlab",
	"mathematica",
	"mermaid",
	"nix",
	"objective-c",
	"ocaml",
	"pascal",
	"perl",
	"php",
	"plain text",
	"powershell",
	"prolog",
	"protobuf",
	"purescript",
	"python",
	"r",
	"racket",
	"reason",
	"ruby",
	"rust",
	"sass",
	"scala",
	"scheme",
	"scss",
	"shell",
	"solidity",
	"sql",
	"swift",
	"toml",
	"typescript",
	"vb.net",
	"verilog",
	"vhdl",
	"visual basic",
	"webassembly",
	"xml",
	"yaml",
]);

const CODE_LANGUAGE_ALIASES: Record<string, string> = {
	cjs: "javascript",
	cpp: "c++",
	cs: "c#",
	csharp: "c#",
	dockerfile: "docker",
	ex: "elixir",
	exs: "elixir",
	fsharp: "f#",
	golang: "go",
	hs: "haskell",
	js: "javascript",
	jsonc: "json",
	jsx: "javascript",
	kt: "kotlin",
	md: "markdown",
	mjs: "javascript",
	objc: "objective-c",
	plaintext: "plain text",
	proto: "protobuf",
	ps1: "powershell",
	py: "python",
	rb: "ruby",
	rs: "rust",
	sh: "shell",
	text: "plain text",
	ts: "typescript",
	tsx: "typescript",
	txt: "plain text",
	yml: "yaml",
	zsh: "shell",
};

/** A rich text item of a request, as Notion takes it. */
interface NotionRichTextItem {
	type: "text";
	text: { content: string; link?: { url: string } };
	annotations?: Partial<
		Record<"bold" | "italic" | "strikethrough" | "code", true>
	>;
}

/** A block of a request: `type` and the object under that key, without children. */
type NotionBlockBody = { type: string } & Record<string, unknown>;

/**
 * A block to create with its children. A table's children are its rows, which Notion takes under
 * `table.children` rather than as the block's own children.
 */
interface NotionBlockNode {
	block: NotionBlockBody;
	children: NotionBlockNode[];
}

interface NotionObject {
	object: string;
	id: string;
	url?: string;
	archived?: boolean;
	in_trash?: boolean;
	properties?: Record<string, { type?: string }>;
}

type Parent =
	| { page_id: string; titleProperty: "title" }
	| { database_id: string; titleProperty: string };

/** A block serialized for a request, and the children that did not fit and are appended once it has an ID. */
interface Serialized {
	json: Record<string, unknown>;
	rest: NotionBlockNode[];
	blocks: number;
	bytes: number;
}

/**
 * Creates Notion pages with the internal integration's token, under a page or database that has been shared
 * with the integration. The integration is the page's creator; who asked for it is not recorded in Notion.
 */
export class NotionApiPageWriter implements NotionPageWriter {
	readonly #token: string;
	readonly #api: NotionApi;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `token` is `NOTION_TOKEN`; empty or unset, every page is refused as not set up. `fetch`
	 *   defaults to the global one; tests pass a fake Notion API. `locale` is the language of the reasons it
	 *   throws; defaults to `ja`.
	 */
	constructor(deps: {
		token: string | undefined;
		fetch?: typeof fetch;
		locale?: LocaleSource;
	}) {
		this.#token = deps.token?.trim() ?? "";
		this.#api = new NotionApi({ token: this.#token, fetch: deps.fetch });
		this.#locale = deps.locale ?? defaultLocale;
	}

	/**
	 * Creates a page titled `title` under the page or database `parentUrl` links to, with `markdown`
	 * ({@link parseMarkdown}) as its blocks. Under a database, the title goes into the database's title
	 * property and the other properties are left empty.
	 *
	 * The page is created with as many leading blocks as one request can take, and the rest is appended in
	 * further requests. If appending fails, the half-written page is moved to the trash, so that asking again
	 * does not leave two pages.
	 *
	 * @throws {DocumentWriteError} When `NOTION_TOKEN` is not set, the link is not a Notion link with an ID, the
	 *   parent is not shared with the integration or is in the trash, the integration lacks a capability, or
	 *   Notion refuses or fails.
	 */
	async create(
		input: { parentUrl: string; title: string; markdown: string },
		_requester: ChatUser,
	): Promise<CreatedDocument> {
		const id = parseParentUrl(input.parentUrl);
		if (this.#token === "") {
			throw new DocumentWriteError("Notion はまだ設定されていません");
		}
		const title = input.title.trim();
		if (title === "") {
			throw new DocumentWriteError("ページのタイトルが空です");
		}
		const parent = await this.#parent(id);
		const nodes = notionBlocks(parseMarkdown(input.markdown));
		const { json: children, count } = firstRequest(nodes);
		const { titleProperty, ...parentRef } = parent;
		let page: NotionObject;
		try {
			page = await this.#api.call<NotionObject>("POST", "pages", {
				parent: parentRef,
				properties: { [titleProperty]: { title: plainRichText(title) } },
				children,
			});
		} catch (error) {
			throw toWriteError(error, "insert");
		}
		try {
			await this.#append(page.id, nodes.slice(count));
		} catch (error) {
			throw await this.#abandon(page, error);
		}
		return { title, url: page.url ?? notionUrl(page.id) };
	}

	/** Finds whether `id` is a page or a database, in the order the reader tries them. */
	async #parent(id: string): Promise<Parent> {
		let page: NotionObject;
		try {
			page = await this.#api.call<NotionObject>("GET", `pages/${id}`);
		} catch (error) {
			if (isMissing(error)) {
				return this.#database(id);
			}
			throw toWriteError(error, "read");
		}
		checkNotTrashed(page);
		return { page_id: page.id, titleProperty: "title" };
	}

	async #database(id: string): Promise<Parent> {
		let database: NotionObject;
		try {
			database = await this.#api.call<NotionObject>("GET", `databases/${id}`);
		} catch (error) {
			if (isMissing(error)) {
				throw new DocumentWriteError(NOT_SHARED);
			}
			throw toWriteError(error, "read");
		}
		checkNotTrashed(database);
		const titleProperty = Object.entries(database.properties ?? {}).find(
			([, property]) => property.type === "title",
		)?.[0];
		if (titleProperty === undefined) {
			throw new DocumentWriteError(
				"親のデータベースにタイトルの列がないため、ページを作れません。別のページかデータベースを親にしてください",
			);
		}
		return { database_id: database.id, titleProperty };
	}

	/** Appends `nodes` to `parentId` in as few requests as the limits allow, then each block's leftover children. */
	async #append(parentId: string, nodes: NotionBlockNode[]): Promise<void> {
		let start = 0;
		while (start < nodes.length) {
			const chunk = takeRequest(nodes.slice(start), true);
			const answer = await this.#api.call<{ results: { id: string }[] }>(
				"PATCH",
				`blocks/${parentId}/children`,
				{ children: chunk.map((serialized) => serialized.json) },
			);
			for (const [i, serialized] of chunk.entries()) {
				if (serialized.rest.length === 0) {
					continue;
				}
				const created = answer.results[i];
				if (created === undefined) {
					throw new Error(
						`Notion answered ${answer.results.length} blocks for ${chunk.length} appended to ${parentId}`,
					);
				}
				await this.#append(created.id, serialized.rest);
			}
			start += chunk.length;
		}
	}

	/** Moves a half-written page to the trash and returns the error to throw for the failure. */
	async #abandon(page: NotionObject, error: unknown): Promise<unknown> {
		const reason = toWriteError(error, "insert");
		try {
			await this.#api.call("PATCH", `pages/${page.id}`, { archived: true });
		} catch (archiveError) {
			console.error(
				`Notion page ${page.id} was left half-written`,
				archiveError,
			);
			if (!(reason instanceof DocumentWriteError)) {
				return reason;
			}
			return new DocumentWriteError(
				`本文の途中までしか書き込めませんでした。途中までのページが残っているので、Notion で削除してください: ${page.url ?? notionUrl(page.id)}\n${reason.message}`,
			);
		}
		if (!(reason instanceof DocumentWriteError)) {
			return reason;
		}
		return new DocumentWriteError(
			`本文の途中で書き込めなくなったため、作りかけのページをゴミ箱に移しました。${reason.message}`,
		);
	}
}

/**
 * Returns the ID of the page or database a parent link points to.
 *
 * @throws {DocumentWriteError} If `url` is not a Notion link with an ID.
 */
function parseParentUrl(url: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new DocumentWriteError(
			`${url} は URL として読めません。親にする Notion のページかデータベースのリンクを渡してください`,
		);
	}
	const id = notionIdFromUrl(parsed);
	if (id === null) {
		throw new DocumentWriteError(
			"親にする Notion のページかデータベースのリンク（「リンクをコピー」で取れるもの）を渡してください",
		);
	}
	return id;
}

function checkNotTrashed(parent: NotionObject): void {
	if (parent.archived === true || parent.in_trash === true) {
		throw new DocumentWriteError(
			"親の Notion のページかデータベースがゴミ箱にあるため、その下にページを作れません。Notion で元に戻すか、別の親を指定してください",
		);
	}
}

function notionUrl(id: string): string {
	return `https://www.notion.so/${id.replaceAll("-", "")}`;
}

function isMissing(error: unknown): boolean {
	return (
		error instanceof NotionApiError &&
		(error.code === "object_not_found" || error.code === "validation_error")
	);
}

/**
 * Turns a failed call into the reason for the thread. `stage` tells which capability a `restricted_resource`
 * is missing: reading the parent, or inserting the page.
 */
function toWriteError(error: unknown, stage: "read" | "insert"): unknown {
	if (error instanceof NotionUnreachableError) {
		return new DocumentWriteError(
			"Notion に接続できませんでした。しばらくしてからやり直してください",
		);
	}
	if (error instanceof NotionInvalidResponseError) {
		return new DocumentWriteError(
			`Notion の API が応答しませんでした（${error.status}）。しばらくしてからやり直してください`,
		);
	}
	if (!(error instanceof NotionApiError)) {
		return error;
	}
	if (error.status === 429) {
		return new DocumentWriteError(RATE_LIMITED);
	}
	if (error.code === "object_not_found" || error.code === "unauthorized") {
		return new DocumentWriteError(NOT_SHARED);
	}
	if (error.code === "restricted_resource") {
		return new DocumentWriteError(
			stage === "read"
				? "Notion の integration にコンテンツを読む権限がありません。管理者に integration の「コンテンツを読み取る」を有効にしてもらってください"
				: "Notion の integration にコンテンツを挿入する権限がありません。管理者に integration の「コンテンツを挿入」を有効にしてもらってください",
		);
	}
	if (error.status >= 500) {
		return new DocumentWriteError(
			`Notion の API が応答しませんでした（${error.status}）。しばらくしてからやり直してください`,
		);
	}
	return new DocumentWriteError(
		`Notion にページを作れませんでした（${error.code}）`,
	);
}

/**
 * Picks the leading blocks that go into the page's creation: as many as one request takes, up to the first
 * block whose children do not all fit, since the blocks created with a page are not answered with their IDs.
 */
function firstRequest(nodes: NotionBlockNode[]): {
	json: Record<string, unknown>[];
	count: number;
} {
	const chunk = takeRequest(nodes, false);
	return {
		json: chunk.map((serialized) => serialized.json),
		count: chunk.length,
	};
}

/**
 * Serializes the leading `nodes` that fit in one request. With `allowRest`, a block may leave children to
 * append once it is created; without it, the request stops before such a block.
 */
function takeRequest(
	nodes: NotionBlockNode[],
	allowRest: boolean,
): Serialized[] {
	const chunk: Serialized[] = [];
	let blocks = 0;
	let bytes = 0;
	for (const node of nodes) {
		const serialized = serialize(node);
		if (!allowRest && serialized.rest.length > 0) {
			break;
		}
		if (
			chunk.length > 0 &&
			(chunk.length === MAX_CHILDREN ||
				blocks + serialized.blocks > MAX_BLOCKS_PER_REQUEST ||
				bytes + serialized.bytes > MAX_REQUEST_BYTES)
		) {
			break;
		}
		chunk.push(serialized);
		blocks += serialized.blocks;
		bytes += serialized.bytes;
	}
	return chunk;
}

/**
 * Serializes a block with the leading children that have no children of their own, up to 100: Notion takes
 * only one level of children in a request.
 */
function serialize(node: NotionBlockNode): Serialized {
	let count = 0;
	while (
		count < node.children.length &&
		count < MAX_CHILDREN &&
		node.children[count].children.length === 0
	) {
		count++;
	}
	const inline = node.children.slice(0, count).map((child) => child.block);
	const { type } = node.block;
	const content = node.block[type] as Record<string, unknown>;
	const json: Record<string, unknown> =
		inline.length === 0
			? node.block
			: { ...node.block, [type]: { ...content, children: inline } };
	return {
		json,
		rest: node.children.slice(count),
		blocks: 1 + count,
		bytes: new TextEncoder().encode(JSON.stringify(json)).byteLength,
	};
}

/**
 * Turns parsed Markdown into Notion blocks with their children. Text longer than Notion takes in one rich
 * text item is split into several items, and a block with more items than Notion takes continues in
 * paragraphs.
 */
function notionBlocks(blocks: MarkdownBlock[]): NotionBlockNode[] {
	return blocks.flatMap(blockNodes);
}

function blockNodes(block: MarkdownBlock): NotionBlockNode[] {
	switch (block.type) {
		case "heading": {
			const [first, ...overflow] = richTextChunks(block.content);
			return [
				leaf(`heading_${block.level}`, { rich_text: first }),
				...overflow.map(paragraphNode),
			];
		}
		case "paragraph": {
			return richTextChunks(block.content).map(paragraphNode);
		}
		case "list":
			return block.items.map((item) => listItemNode(item, block.ordered));
		case "code": {
			const language = codeLanguage(block.language);
			const parts = splitText(block.text);
			const groups: string[][] =
				parts.length === 0 ? [[]] : chunk(parts, MAX_RICH_TEXT_ITEMS);
			return groups.map((group) =>
				leaf("code", {
					rich_text: group.map((content) => textItem(content)),
					language,
				}),
			);
		}
		case "quote": {
			const [head, ...tail] = block.children;
			if (head?.type === "paragraph") {
				return [textWithChildren("quote", head.content, {}, tail)];
			}
			return [textWithChildren("quote", [], {}, block.children)];
		}
		case "divider":
			return [leaf("divider", {})];
		case "table":
			return [
				{
					block: {
						type: "table",
						table: {
							table_width: block.header.length,
							has_column_header: true,
							has_row_header: false,
						},
					},
					children: [block.header, ...block.rows].map((row) =>
						leaf("table_row", { cells: row.map(cellRichText) }),
					),
				},
			];
	}
}

function listItemNode(
	item: MarkdownListItem,
	ordered: boolean,
): NotionBlockNode {
	if (item.checked !== null) {
		return textWithChildren(
			"to_do",
			item.content,
			{ checked: item.checked },
			item.children,
		);
	}
	return textWithChildren(
		ordered ? "numbered_list_item" : "bulleted_list_item",
		item.content,
		{},
		item.children,
	);
}

/** A block with text and children; text past one block's rich text limit continues in its first children. */
function textWithChildren(
	type: string,
	content: MarkdownInline[],
	fields: Record<string, unknown>,
	children: MarkdownBlock[],
): NotionBlockNode {
	const [first, ...overflow] = richTextChunks(content);
	return {
		block: { type, [type]: { rich_text: first, ...fields } },
		children: [...overflow.map(paragraphNode), ...notionBlocks(children)],
	};
}

function leaf(type: string, content: Record<string, unknown>): NotionBlockNode {
	return { block: { type, [type]: content }, children: [] };
}

function paragraphNode(richText: NotionRichTextItem[]): NotionBlockNode {
	return leaf("paragraph", { rich_text: richText });
}

function codeLanguage(language: string | null): string {
	if (language === null) {
		return "plain text";
	}
	const lower = language.toLowerCase();
	if (CODE_LANGUAGES.has(lower)) {
		return lower;
	}
	return CODE_LANGUAGE_ALIASES[lower] ?? "plain text";
}

/**
 * Returns a table cell's rich text. A cell cannot continue in another block, so a cell with more items than
 * Notion takes keeps its text without its formatting.
 */
function cellRichText(cell: MarkdownInline[]): NotionRichTextItem[] {
	const items = richText(cell);
	if (items.length <= MAX_RICH_TEXT_ITEMS) {
		return items;
	}
	return plainRichText(items.map((item) => item.text.content).join(""));
}

/** Returns `text` as unformatted rich text items. */
function plainRichText(text: string): NotionRichTextItem[] {
	return splitText(text).map((content) => textItem(content));
}

/** Splits rich text into groups that each fit one block; there is always at least one, maybe empty. */
function richTextChunks(content: MarkdownInline[]): NotionRichTextItem[][] {
	const items = richText(content);
	return items.length === 0 ? [[]] : chunk(items, MAX_RICH_TEXT_ITEMS);
}

interface Style {
	bold?: true;
	italic?: true;
	strikethrough?: true;
	code?: true;
	link?: string;
}

/**
 * Turns inline Markdown into rich text items: runs with the same formatting and link are merged, then split
 * where they exceed Notion's length limit.
 */
function richText(content: MarkdownInline[]): NotionRichTextItem[] {
	const runs: { text: string; style: Style }[] = [];
	const push = (text: string, style: Style) => {
		if (text === "") {
			return;
		}
		const last = runs[runs.length - 1];
		if (last !== undefined && sameStyle(last.style, style)) {
			last.text += text;
		} else {
			runs.push({ text, style });
		}
	};
	const walk = (inlines: MarkdownInline[], style: Style) => {
		for (const inline of inlines) {
			switch (inline.type) {
				case "text":
					push(inline.text, style);
					break;
				case "code":
					push(inline.text, { ...style, code: true });
					break;
				case "bold":
					walk(inline.children, { ...style, bold: true });
					break;
				case "italic":
					walk(inline.children, { ...style, italic: true });
					break;
				case "strikethrough":
					walk(inline.children, { ...style, strikethrough: true });
					break;
				case "link": {
					const url = linkUrl(inline.url);
					walk(inline.children, url === null ? style : { ...style, link: url });
					break;
				}
			}
		}
	};
	walk(content, {});
	return runs.flatMap(({ text, style }) =>
		splitText(text).map((part) => textItem(part, style)),
	);
}

function sameStyle(a: Style, b: Style): boolean {
	return (
		a.bold === b.bold &&
		a.italic === b.italic &&
		a.strikethrough === b.strikethrough &&
		a.code === b.code &&
		a.link === b.link
	);
}

/** Returns the URL a link can keep in Notion, or `null` for one Notion would refuse (relative, too long). */
function linkUrl(url: string): string | null {
	if (url.length > MAX_LINK_LENGTH) {
		return null;
	}
	try {
		return LINK_PROTOCOLS.has(new URL(url).protocol) ? url : null;
	} catch {
		return null;
	}
}

function textItem(content: string, style: Style = {}): NotionRichTextItem {
	const { link, ...annotations } = style;
	const item: NotionRichTextItem = {
		type: "text",
		text: link === undefined ? { content } : { content, link: { url: link } },
	};
	if (Object.keys(annotations).length > 0) {
		item.annotations = annotations;
	}
	return item;
}

/** Splits `text` into pieces Notion takes in one rich text item, without splitting a surrogate pair. */
function splitText(text: string): string[] {
	const parts: string[] = [];
	let start = 0;
	while (text.length - start > MAX_TEXT_LENGTH) {
		let end = start + MAX_TEXT_LENGTH;
		const last = text.charCodeAt(end - 1);
		if (last >= 0xd800 && last <= 0xdbff) {
			end--;
		}
		parts.push(text.slice(start, end));
		start = end;
	}
	if (start < text.length) {
		parts.push(text.slice(start));
	}
	return parts;
}

function chunk<T>(items: T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let i = 0; i < items.length; i += size) {
		chunks.push(items.slice(i, i + size));
	}
	return chunks;
}
