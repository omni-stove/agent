import type { ChatUser } from "../types";
import {
	ReferenceReadError,
	type ReferenceSnapshot,
	type SourceReader,
} from "./types";

const NOTION_API = "https://api.notion.com/v1/";
// `POST /v1/databases/{id}/query` and the schema in `GET /v1/databases/{id}` only exist up to this version;
// later versions move both to data sources.
const NOTION_VERSION = "2022-06-28";
// A page or database larger than this is cut off rather than read in full: the planner reads the whole
// original, and a wiki-sized page would crowd out the code it has to read.
const MAX_BLOCKS = 2000;
const MAX_ROWS = 500;
const PAGE_SIZE = 100;
const ID_AT_END =
	/([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;
const ID_ONLY =
	/^([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
// These blocks' children are another page or database, which is a material of its own and is read from its
// own link; following them would read a whole page tree.
const SEPARATE_BLOCK_TYPES = new Set(["child_page", "child_database"]);

const NOT_SHARED =
	"Notion の integration にこのページが共有されていません。ページの「接続」に agent を追加してください";
const RATE_LIMITED =
	"Notion の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください";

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

interface NotionError {
	object: "error";
	status: number;
	code: string;
	message?: string;
}

/** A Notion API call that failed with Notion's error object, kept so the caller can choose what to try next. */
class NotionApiError extends Error {
	override readonly name = "NotionApiError";
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

/**
 * Reads a Notion page or database from its link (`https://www.notion.so/...` or
 * `https://<workspace>.notion.site/...`) with the internal integration's token.
 *
 * Only what has been shared with the integration can be read, and that is everything the agent reads: whether
 * the requester can read it in Notion is not checked. The snapshot is Notion's own JSON (`application/json`),
 * not a rendering of it: a page is `{ page, blocks, truncated }` with each block's children, read recursively,
 * in its `children`; a database is `{ database, rows, truncated }` with its schema and every row.
 */
export class NotionReferenceReader implements SourceReader {
	readonly sourceName = "Notion のページ";
	readonly #token: string;
	readonly #fetch: typeof fetch;

	/**
	 * @param deps `token` is `NOTION_TOKEN`; empty or unset, links are still taken and refused as not set up.
	 *   `fetch` defaults to the global one; tests pass a fake Notion API.
	 */
	constructor(deps: { token: string | undefined; fetch?: typeof fetch }) {
		this.#token = deps.token?.trim() ?? "";
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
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
		const id = parseNotionUrl(url);
		if (this.#token === "") {
			throw new ReferenceReadError("Notion はまだ設定されていません");
		}
		let page: NotionObject;
		try {
			page = await this.#call<NotionObject>("GET", `pages/${id}`);
		} catch (error) {
			if (isMissing(error)) {
				return this.#readDatabase(url.trim(), id);
			}
			throw toReadError(error);
		}
		return this.#readPage(url.trim(), page);
	}

	async #readPage(url: string, page: NotionObject): Promise<ReferenceSnapshot> {
		const state = { count: 0, truncated: false };
		const blocks = await this.#children(page.id, state);
		return {
			title: `Notion: ${pageTitle(page)}`,
			url,
			contentType: "application/json",
			body: JSON.stringify({ page, blocks, truncated: state.truncated }),
		};
	}

	async #readDatabase(url: string, id: string): Promise<ReferenceSnapshot> {
		let database: NotionObject;
		try {
			database = await this.#call<NotionObject>("GET", `databases/${id}`);
		} catch (error) {
			if (isMissing(error)) {
				throw new ReferenceReadError(NOT_SHARED);
			}
			throw toReadError(error);
		}
		try {
			const rows: NotionObject[] = [];
			let cursor: string | null = null;
			do {
				const query: Record<string, unknown> = { page_size: PAGE_SIZE };
				if (cursor !== null) {
					query.start_cursor = cursor;
				}
				const list = await this.#call<NotionList<NotionObject>>(
					"POST",
					`databases/${database.id}/query`,
					query,
				);
				rows.push(...list.results);
				cursor = list.has_more ? list.next_cursor : null;
			} while (cursor !== null && rows.length < MAX_ROWS);
			return {
				title: `Notion: ${titleText(database.title)}`,
				url,
				contentType: "application/json",
				body: JSON.stringify({
					database,
					rows: rows.slice(0, MAX_ROWS),
					truncated: rows.length > MAX_ROWS || cursor !== null,
				}),
			};
		} catch (error) {
			throw toReadError(error);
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
				list = await this.#call<NotionList<NotionBlock>>(
					"GET",
					`blocks/${blockId}/children?${query}`,
				);
			} catch (error) {
				throw toReadError(error);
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

	/**
	 * @throws {NotionApiError} When Notion answers with its error object.
	 * @throws {ReferenceReadError} When Notion cannot be reached or does not answer with JSON.
	 */
	async #call<T>(
		method: "GET" | "POST",
		path: string,
		body?: unknown,
	): Promise<T> {
		const endpoint = path.split("?", 1)[0];
		const init: RequestInit = {
			method,
			headers: {
				Authorization: `Bearer ${this.#token}`,
				"Notion-Version": NOTION_VERSION,
				"Content-Type": "application/json",
			},
		};
		if (body !== undefined) {
			init.body = JSON.stringify(body);
		}
		let response: Response;
		try {
			response = await this.#fetch(`${NOTION_API}${path}`, init);
		} catch (error) {
			console.error(`Notion ${method} ${endpoint} could not be called`, error);
			throw new ReferenceReadError(
				"Notion に接続できませんでした。しばらくしてからやり直してください",
			);
		}
		if (response.status === 429) {
			throw new NotionApiError(429, "rate_limited", RATE_LIMITED);
		}
		let json: T | NotionError;
		try {
			json = (await response.json()) as T | NotionError;
		} catch {
			console.error(
				`Notion ${method} ${endpoint} answered ${response.status} without JSON`,
			);
			throw new ReferenceReadError(
				`Notion の API が応答しませんでした（${response.status}）。しばらくしてからやり直してください`,
			);
		}
		if (!response.ok) {
			const error = json as Partial<NotionError>;
			const code = error.code ?? "unknown_error";
			console.warn(
				`Notion ${method} ${endpoint} failed: ${response.status} ${code} ${error.message ?? ""}`,
			);
			throw new NotionApiError(response.status, code, error.message ?? code);
		}
		return json as T;
	}
}

/**
 * Returns the ID of the page or database a Notion link points to, as a hyphenated lowercase UUID: the 32 hex
 * digits (or UUID) at the end of the path, or those in `?p=`, which names the page opened over another one.
 *
 * @throws {ReferenceReadError} If `url` is not a Notion link with an ID.
 */
export function parseNotionUrl(url: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new ReferenceReadError(`${url} は URL として読めません`);
	}
	const peeked = parsed.searchParams.get("p");
	const match =
		peeked !== null && ID_ONLY.test(peeked)
			? ID_ONLY.exec(peeked)
			: ID_AT_END.exec(parsed.pathname);
	if (!isNotionUrl(parsed) || match === null) {
		throw new ReferenceReadError(
			"Notion のページのリンク（ページの「リンクをコピー」で取れるもの）を渡してください",
		);
	}
	const hex = match[1].replaceAll("-", "").toLowerCase();
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function isNotionUrl(url: URL): boolean {
	return (
		url.protocol === "https:" &&
		(url.hostname === "www.notion.so" ||
			url.hostname === "notion.so" ||
			url.hostname.endsWith(".notion.site"))
	);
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

function toReadError(error: unknown): unknown {
	if (!(error instanceof NotionApiError)) {
		return error;
	}
	if (error.status === 429) {
		return new ReferenceReadError(RATE_LIMITED);
	}
	if (error.code === "object_not_found" || error.code === "unauthorized") {
		return new ReferenceReadError(NOT_SHARED);
	}
	if (error.code === "restricted_resource") {
		return new ReferenceReadError(
			"Notion の integration にコンテンツを読む権限がありません。管理者に integration の「コンテンツを読み取る」を有効にしてもらってください",
		);
	}
	if (error.status >= 500) {
		return new ReferenceReadError(
			`Notion の API が応答しませんでした（${error.status}）。しばらくしてからやり直してください`,
		);
	}
	return new ReferenceReadError(`Notion から読めませんでした（${error.code}）`);
}

function pageTitle(page: NotionObject): string {
	const properties = (page.properties ?? {}) as Record<
		string,
		{ type?: string; title?: unknown }
	>;
	const title = Object.values(properties).find(
		(property) => property.type === "title",
	);
	return titleText(title?.title);
}

function titleText(richText: unknown): string {
	const text = Array.isArray(richText)
		? (richText as NotionRichText[])
				.map((part) => part.plain_text ?? "")
				.join("")
				.trim()
		: "";
	return text === "" ? "無題" : text;
}
