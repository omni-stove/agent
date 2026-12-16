import type { Locale, LocaleSource } from "../i18n/locale";
import {
	isNotionUrl,
	NotionApi,
	NotionApiError,
	NotionInvalidResponseError,
	NotionUnreachableError,
	notionIdFromUrl,
} from "../notion/api";
import type { ChatUser } from "../types";
import { type ReferenceWords, referenceWords } from "./messages";
import {
	ReferenceReadError,
	type ReferenceSnapshot,
	type SourceReader,
} from "./types";

// A page or database larger than this is cut off rather than read in full: the planner reads the whole
// original, and a wiki-sized page would crowd out the code it has to read.
const MAX_BLOCKS = 2000;
const MAX_ROWS = 500;
const PAGE_SIZE = 100;
// These blocks' children are another page or database, which is a material of its own and is read from its
// own link; following them would read a whole page tree.
const SEPARATE_BLOCK_TYPES = new Set(["child_page", "child_database"]);

interface NotionRichText {
	plain_text?: string;
}

interface NotionObject {
	object: string;
	id: string;
	[key: string]: unknown;
}

interface NotionBlock extends NotionObject {
	type?: string;
	has_children?: boolean;
	children?: NotionBlock[];
}

interface NotionList<T> {
	results: T[];
	has_more: boolean;
	next_cursor: string | null;
}

/**
 * Reads a Notion page or database from its link (`https://www.notion.so/...` or
 * `https://<workspace>.notion.site/...`) with the internal integration's token.
 *
 * Only what has been shared with the integration can be read, and that is everything the agent reads: whether
 * the requester can read it in Notion is not checked. The snapshot is Notion's own JSON (`application/json`),
 * not a rendering of it: a page is `{ page, blocks, truncated }` with each block's children, read recursively,
 * in its `children`; a database is `{ database, rows, truncated }` with its schema and its rows. A page
 * is cut at {@link MAX_BLOCKS} blocks and a database at {@link MAX_ROWS} rows.
 *
 * @feature fetch_reference
 */
export class NotionReferenceReader implements SourceReader {
	readonly #token: string;
	readonly #api: NotionApi;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `token` is `NOTION_TOKEN`; empty or unset, links are still taken and refused as not set up.
	 *   `fetch` defaults to the global one; tests pass a fake Notion API. `locale` is the language of the reasons
	 *   it throws and of the snapshot's title.
	 */
	constructor(deps: {
		token: string | undefined;
		fetch?: typeof fetch;
		locale: LocaleSource;
	}) {
		this.#token = deps.token?.trim() ?? "";
		this.#api = new NotionApi({ token: this.#token, fetch: deps.fetch });
		this.#locale = deps.locale;
	}

	get sourceName(): string {
		return this.#words().notion.sourceName;
	}

	#words(): ReferenceWords {
		return referenceWords(this.#locale());
	}

	/** Returns whether `url` is on Notion's hosts, so that a link without an ID is refused with a reason. */
	handles(url: URL): boolean {
		return isNotionUrl(url);
	}

	/**
	 * Reads the page, or the database, the link points to.
	 *
	 * @throws {ReferenceReadError} When `NOTION_TOKEN` is not set, the link has no page ID, the page is not
	 *   shared with the integration, or Notion refuses or fails.
	 */
	async read(url: string, _requester: ChatUser): Promise<ReferenceSnapshot> {
		const words = this.#words();
		const id = parseNotionUrl(url, this.#locale());
		if (this.#token === "") {
			throw new ReferenceReadError(words.notConfigured("Notion"));
		}
		let page: NotionObject;
		try {
			page = await this.#api.call<NotionObject>("GET", `pages/${id}`);
		} catch (error) {
			if (isMissing(error)) {
				return this.#readDatabase(url.trim(), id);
			}
			throw toReadError(error, words);
		}
		return this.#readPage(url.trim(), page);
	}

	async #readPage(url: string, page: NotionObject): Promise<ReferenceSnapshot> {
		const state = { count: 0, truncated: false };
		const blocks = await this.#children(page.id, state);
		return {
			title: `Notion: ${pageTitle(page, this.#words())}`,
			url,
			contentType: "application/json",
			body: JSON.stringify({ page, blocks, truncated: state.truncated }),
		};
	}

	async #readDatabase(url: string, id: string): Promise<ReferenceSnapshot> {
		const words = this.#words();
		let database: NotionObject;
		try {
			database = await this.#api.call<NotionObject>("GET", `databases/${id}`);
		} catch (error) {
			if (isMissing(error)) {
				throw new ReferenceReadError(words.notion.notShared);
			}
			throw toReadError(error, words);
		}
		try {
			const rows: NotionObject[] = [];
			let cursor: string | null = null;
			do {
				const query: Record<string, unknown> = { page_size: PAGE_SIZE };
				if (cursor !== null) {
					query.start_cursor = cursor;
				}
				const list = await this.#api.call<NotionList<NotionObject>>(
					"POST",
					`databases/${database.id}/query`,
					query,
				);
				rows.push(...list.results);
				cursor = list.has_more ? list.next_cursor : null;
			} while (cursor !== null && rows.length < MAX_ROWS);
			return {
				title: `Notion: ${titleText(database.title, words)}`,
				url,
				contentType: "application/json",
				body: JSON.stringify({
					database,
					rows: rows.slice(0, MAX_ROWS),
					truncated: rows.length > MAX_ROWS || cursor !== null,
				}),
			};
		} catch (error) {
			throw toReadError(error, words);
		}
	}

	/**
	 * Reads `blockId`'s children in document order, depth first, so that a page cut off at {@link MAX_BLOCKS}
	 * keeps everything before the cut.
	 */
	async #children(
		blockId: string,
		state: { count: number; truncated: boolean },
	): Promise<NotionBlock[]> {
		const blocks: NotionBlock[] = [];
		let cursor: string | null = null;
		do {
			const query = new URLSearchParams({ page_size: String(PAGE_SIZE) });
			if (cursor !== null) {
				query.set("start_cursor", cursor);
			}
			let list: NotionList<NotionBlock>;
			try {
				list = await this.#api.call<NotionList<NotionBlock>>(
					"GET",
					`blocks/${blockId}/children?${query}`,
				);
			} catch (error) {
				throw toReadError(error, this.#words());
			}
			for (const block of list.results) {
				if (state.count >= MAX_BLOCKS) {
					state.truncated = true;
					return blocks;
				}
				state.count++;
				blocks.push(block);
				if (!hasOwnChildren(block)) {
					continue;
				}
				if (state.count >= MAX_BLOCKS) {
					state.truncated = true;
					return blocks;
				}
				block.children = await this.#children(block.id, state);
				if (state.truncated) {
					return blocks;
				}
			}
			cursor = list.has_more ? list.next_cursor : null;
			if (cursor !== null && state.count >= MAX_BLOCKS) {
				state.truncated = true;
				return blocks;
			}
		} while (cursor !== null);
		return blocks;
	}
}

/**
 * Returns the ID of the page or database a Notion link points to, as a hyphenated lowercase UUID (see
 * {@link notionIdFromUrl}).
 *
 * @param locale The language of the error's reason.
 * @throws {ReferenceReadError} If `url` is not a Notion link with an ID.
 */
export function parseNotionUrl(url: string, locale: Locale): string {
	const words = referenceWords(locale);
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new ReferenceReadError(words.notUrl(url));
	}
	const id = notionIdFromUrl(parsed);
	if (id === null) {
		throw new ReferenceReadError(words.notion.notPageLink);
	}
	return id;
}

function isMissing(error: unknown): boolean {
	return (
		error instanceof NotionApiError &&
		(error.code === "object_not_found" || error.code === "validation_error")
	);
}

function hasOwnChildren(block: NotionBlock): boolean {
	return (
		block.has_children === true && !SEPARATE_BLOCK_TYPES.has(block.type ?? "")
	);
}

function toReadError(error: unknown, words: ReferenceWords): unknown {
	if (error instanceof NotionUnreachableError) {
		return new ReferenceReadError(words.unreachable("Notion"));
	}
	if (error instanceof NotionInvalidResponseError) {
		return new ReferenceReadError(words.noAnswer("Notion", error.status));
	}
	if (!(error instanceof NotionApiError)) {
		return error;
	}
	if (error.status === 429) {
		return new ReferenceReadError(words.rateLimited("Notion"));
	}
	if (error.code === "object_not_found" || error.code === "unauthorized") {
		return new ReferenceReadError(words.notion.notShared);
	}
	if (error.code === "restricted_resource") {
		return new ReferenceReadError(words.notion.cannotRead);
	}
	if (error.status >= 500) {
		return new ReferenceReadError(words.noAnswer("Notion", error.status));
	}
	return new ReferenceReadError(words.notion.failed(error.code));
}

function pageTitle(page: NotionObject, words: ReferenceWords): string {
	const properties = (page.properties ?? {}) as Record<
		string,
		{ type?: string; title?: unknown }
	>;
	const title = Object.values(properties).find(
		(property) => property.type === "title",
	);
	return titleText(title?.title, words);
}

function titleText(richText: unknown, words: ReferenceWords): string {
	const text = Array.isArray(richText)
		? (richText as NotionRichText[])
				.map((part) => part.plain_text ?? "")
				.join("")
				.trim()
		: "";
	return text === "" ? words.untitled : text;
}
