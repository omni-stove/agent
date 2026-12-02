import { defaultLocale, type LocaleSource } from "../i18n/locale";
import { htmlText } from "./html-text";

/** A page as {@link WebPageReader.read} returns it. */
export interface WebPage {
	/** The URL the page was read from, after redirects. */
	url: string;
	title: string | null;
	/** The page's readable text, cut at {@link MAX_TEXT_LENGTH} characters. */
	text: string;
	/** `true` when the page was longer than what `text` holds. */
	truncated: boolean;
}

/** Reads public web pages; {@link WebPageReader} is the real one. */
export interface PageReader {
	/**
	 * @param options `blockedHosts` are hostnames never fetched, also when a redirect leads there.
	 * @throws {WebPageError} When the page cannot be read, with the reason to tell the user.
	 */
	read(url: string, options?: { blockedHosts?: string[] }): Promise<WebPage>;
}

/** A page that cannot be read; the message is in Japanese, for the thread. */
export class WebPageError extends Error {
	override name = "WebPageError";
}

/**
 * The User-Agent of every fetch. It names the agent as an automated reader of one page asked for by a person, so a
 * site can tell it from a browser and block it.
 */
export const PAGE_READER_USER_AGENT =
	"Mozilla/5.0 (compatible; agent-page-reader/1.0; reads one page a chat user asked about)";

/** The most characters of a page's text given to the model; about 20,000 tokens of Japanese at most. */
export const MAX_TEXT_LENGTH = 20_000;
// A page over this is cut before it is decoded; the text kept from it is far shorter anyway.
const MAX_BODY_BYTES = 3_000_000;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 10_000;

const ASK_FOR_TEXT = "本文を貼るか、PDF などのファイルで送ってください";

/**
 * Reads a public web page over HTTP(S) and extracts its text, for the conversation tool `read_web_page`.
 *
 * It reads only what a person asked for, one page at a time, so robots.txt is not consulted, as with other
 * user-triggered fetchers; it says what it is in {@link PAGE_READER_USER_AGENT} and gives up on a page that refuses
 * it (401, 403, 429 or a bot challenge) rather than retrying or posing as a browser. Hosts that are not public
 * (`localhost`, IP literals, `.local`, `.internal`) and URLs with credentials are refused, at every redirect too.
 */
export class WebPageReader implements PageReader {
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param options `fetch` defaults to the global one; tests pass a fake. `locale` is the language of the reasons
	 *   it throws; defaults to `ja`.
	 */
	constructor(options: { fetch?: typeof fetch; locale?: LocaleSource } = {}) {
		this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = options.locale ?? defaultLocale;
	}

	async read(
		url: string,
		options: { blockedHosts?: string[] } = {},
	): Promise<WebPage> {
		const blocked = new Set((options.blockedHosts ?? []).map(normalizeHost));
		let target = checkUrl(url, blocked);
		for (let hop = 0; ; hop++) {
			let response: Response;
			try {
				response = await this.#fetch(target.toString(), {
					method: "GET",
					redirect: "manual",
					headers: {
						"User-Agent": PAGE_READER_USER_AGENT,
						Accept:
							"text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
						"Accept-Language": "ja,en;q=0.8",
					},
					signal: AbortSignal.timeout(TIMEOUT_MS),
				});
			} catch (error) {
				console.warn(`fetching ${target} failed`, error);
				throw new WebPageError(`ページに接続できませんでした。${ASK_FOR_TEXT}`);
			}
			if (response.status >= 300 && response.status < 400) {
				const location = response.headers.get("Location");
				if (location === null || hop >= MAX_REDIRECTS) {
					throw new WebPageError(
						`ページの転送が続いて読めませんでした。${ASK_FOR_TEXT}`,
					);
				}
				target = checkUrl(new URL(location, target).toString(), blocked);
				continue;
			}
			return await pageOf(response, target);
		}
	}
}

function checkUrl(raw: string, blocked: ReadonlySet<string>): URL {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new WebPageError("URL の形が正しくありません");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new WebPageError("http か https の URL しか読めません");
	}
	if (url.username !== "" || url.password !== "") {
		throw new WebPageError("認証情報の入った URL は読めません");
	}
	const host = normalizeHost(url.hostname);
	if (
		host === "localhost" ||
		/\.(localhost|local|internal|lan|home|arpa)$/.test(host) ||
		/^[0-9.]+$/.test(host) ||
		host.startsWith("[") ||
		!host.includes(".") ||
		blocked.has(host)
	) {
		throw new WebPageError("公開されていないホストのページは読めません");
	}
	return url;
}

/**
 * Puts a hostname in the form `checkUrl` compares: lower case, without the trailing dots of a fully qualified name.
 *
 * @param host A hostname from a URL or from `blockedHosts`.
 * @returns The hostname to compare, so `agent.example.com.` matches `agent.example.com`.
 */
function normalizeHost(host: string): string {
	return host.toLowerCase().replace(/\.+$/, "");
}

async function pageOf(response: Response, url: URL): Promise<WebPage> {
	if (!response.ok) {
		throw new WebPageError(statusMessage(response));
	}
	const contentType = (
		response.headers.get("Content-Type") ?? ""
	).toLowerCase();
	const mime = contentType.split(";")[0]?.trim() ?? "";
	const html = mime === "text/html" || mime === "application/xhtml+xml";
	if (mime === "application/pdf") {
		throw new WebPageError(
			"PDF はリンクからは読めません。ファイルとして送ってください",
		);
	}
	if (
		!html &&
		!mime.startsWith("text/") &&
		mime !== "application/json" &&
		!mime.endsWith("+json") &&
		!mime.endsWith("+xml") &&
		mime !== "application/xml" &&
		mime !== ""
	) {
		throw new WebPageError(`${mime} のページは読めません`);
	}
	const { bytes, cut } = await readBody(response);
	const decoded = decode(bytes, charsetOf(contentType, bytes, html));
	const extracted = html
		? htmlText(decoded)
		: { title: null, text: decoded.trim() };
	if (extracted.text === "") {
		throw new WebPageError(
			`ページに本文が見つかりませんでした。JavaScript で表示するページかもしれません。${ASK_FOR_TEXT}`,
		);
	}
	const truncated = cut || extracted.text.length > MAX_TEXT_LENGTH;
	return {
		url: url.toString(),
		title: extracted.title,
		text: extracted.text.slice(0, MAX_TEXT_LENGTH),
		truncated,
	};
}

function statusMessage(response: Response): string {
	const status = response.status;
	if (
		status === 401 ||
		status === 403 ||
		status === 429 ||
		response.headers.get("cf-mitigated") === "challenge"
	) {
		return `このページは自動での読み取りを断っているか、ログインが要るため読めませんでした（HTTP ${status}）。${ASK_FOR_TEXT}`;
	}
	if (status === 404 || status === 410) {
		return `ページが見つかりませんでした（HTTP ${status}）`;
	}
	return `ページを読めませんでした（HTTP ${status}）。${ASK_FOR_TEXT}`;
}

async function readBody(
	response: Response,
): Promise<{ bytes: Uint8Array; cut: boolean }> {
	const reader = response.body?.getReader();
	if (reader === undefined) {
		return { bytes: new Uint8Array(), cut: false };
	}
	const chunks: Uint8Array[] = [];
	let size = 0;
	let cut = false;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		chunks.push(value);
		size += value.byteLength;
		if (size >= MAX_BODY_BYTES) {
			cut = true;
			await reader.cancel();
			break;
		}
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { bytes: bytes.subarray(0, MAX_BODY_BYTES), cut };
}

function charsetOf(
	contentType: string,
	bytes: Uint8Array,
	html: boolean,
): string {
	const declared = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
	if (declared !== undefined) {
		return declared;
	}
	if (html) {
		const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
		const meta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
		if (meta !== undefined) {
			return meta;
		}
	}
	return "utf-8";
}

function decode(bytes: Uint8Array, charset: string): string {
	let decoder: TextDecoder;
	try {
		decoder = new TextDecoder(charset);
	} catch {
		throw new WebPageError(`文字コード ${charset} のページは読めません`);
	}
	return decoder.decode(bytes);
}
