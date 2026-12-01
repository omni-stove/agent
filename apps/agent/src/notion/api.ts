/** The base URL of Notion's REST API; paths given to {@link NotionApi.call} are relative to it. */
export const NOTION_API = "https://api.notion.com/v1/";
// `POST /v1/databases/{id}/query` and the schema in `GET /v1/databases/{id}` only exist up to this version;
// later versions move both to data sources.
export const NOTION_VERSION = "2022-06-28";

const ID_AT_END =
	/([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;
const ID_ONLY =
	/^([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Notion's JSON error body. */
interface NotionError {
	object: "error";
	status: number;
	code: string;
	message?: string;
}

/**
 * A Notion API call that Notion refused with a status, kept so the caller can choose what to try next or what
 * to tell the user. `code` is Notion's error code (`object_not_found`, `unauthorized`, `restricted_resource`,
 * `validation_error`…); a 429 is always `rate_limited`, whatever its body. `message` is Notion's own, in English.
 */
export class NotionApiError extends Error {
	override readonly name = "NotionApiError";
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

/** A Notion API call whose request could not be sent or got no response (DNS, connection, `fetch` throwing). */
export class NotionUnreachableError extends Error {
	override readonly name = "NotionUnreachableError";
}

/** A Notion API call answered with a body that is not JSON (a proxy's error page, an empty 502). */
export class NotionInvalidResponseError extends Error {
	override readonly name = "NotionInvalidResponseError";
	/** The HTTP status Notion answered with. */
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

/**
 * Calls Notion's REST API with one integration token. Shared by the reader and the writers, which turn the
 * errors into their own messages.
 */
export class NotionApi {
	readonly #token: string;
	readonly #fetch: typeof fetch;

	/**
	 * @param deps `token` is the integration's token, sent as is. `fetch` defaults to the global one; tests
	 *   pass a fake Notion API.
	 */
	constructor(deps: { token: string; fetch?: typeof fetch }) {
		this.#token = deps.token;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Sends `method` to `path` (relative to {@link NOTION_API}, with its query) and returns the JSON answer.
	 *
	 * @param body Sent as JSON when given.
	 * @throws {NotionApiError} When Notion answers 429, or with an error status and its error object.
	 * @throws {NotionUnreachableError} When Notion cannot be reached.
	 * @throws {NotionInvalidResponseError} When Notion does not answer with JSON.
	 */
	async call<T>(
		method: "GET" | "POST" | "PATCH",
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
			throw new NotionUnreachableError(
				`Notion ${method} ${endpoint} could not be called`,
				{ cause: error },
			);
		}
		// A 429 is not always answered with Notion's JSON, and its body says nothing the status does not.
		if (response.status === 429) {
			await response.body?.cancel();
			throw new NotionApiError(429, "rate_limited", "rate limited");
		}
		let json: T | NotionError;
		try {
			json = (await response.json()) as T | NotionError;
		} catch {
			console.error(
				`Notion ${method} ${endpoint} answered ${response.status} without JSON`,
			);
			throw new NotionInvalidResponseError(
				response.status,
				`Notion ${method} ${endpoint} answered ${response.status} without JSON`,
			);
		}
		if (!response.ok) {
			const error = (json ?? {}) as Partial<NotionError>;
			const code = error.code ?? "unknown_error";
			console.warn(
				`Notion ${method} ${endpoint} failed: ${response.status} ${code} ${error.message ?? ""}`,
			);
			throw new NotionApiError(response.status, code, error.message ?? code);
		}
		return json as T;
	}
}

/** Returns whether `url` is on Notion's hosts (`www.notion.so`, `notion.so`, `<workspace>.notion.site`) over HTTPS. */
export function isNotionUrl(url: URL): boolean {
	return (
		url.protocol === "https:" &&
		(url.hostname === "www.notion.so" ||
			url.hostname === "notion.so" ||
			url.hostname.endsWith(".notion.site"))
	);
}

/**
 * Returns the ID of the page or database a Notion link points to, as a hyphenated lowercase UUID: the 32 hex
 * digits (or UUID) in `?p=`, which names the page opened over another one, or else those at the end of the path.
 *
 * @returns `null` when `url` is not a Notion link ({@link isNotionUrl}) or has no ID.
 */
export function notionIdFromUrl(url: URL): string | null {
	if (!isNotionUrl(url)) {
		return null;
	}
	const peeked = url.searchParams.get("p");
	const match =
		peeked !== null && ID_ONLY.test(peeked)
			? ID_ONLY.exec(peeked)
			: ID_AT_END.exec(url.pathname);
	if (match === null) {
		return null;
	}
	const hex = match[1].replaceAll("-", "").toLowerCase();
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
