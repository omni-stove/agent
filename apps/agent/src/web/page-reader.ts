import type { LocaleSource } from "../i18n/locale";
import { htmlText } from "./html-text";
import { type WebPageWords, webPageWords } from "./messages";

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

/** A PDF as {@link WebPageReader.read} returns it, for the model to read itself. */
export interface WebPdf {
	/** The URL the PDF was read from, after redirects. */
	url: string;
	/** The whole file, at most {@link MAX_PDF_BYTES} bytes. */
	pdf: Uint8Array;
}

/** Reads public web pages; {@link WebPageReader} is the real one. */
export interface PageReader {
	/**
	 * @param options `blockedHosts` are hostnames never fetched, also when a redirect leads there.
	 * @returns The page's text, or the PDF's bytes when the URL serves a PDF.
	 * @throws {WebPageError} When the page cannot be read, with the reason to tell the user.
	 */
	read(
		url: string,
		options?: { blockedHosts?: string[] },
	): Promise<WebPage | WebPdf>;
}

/** A page that cannot be read; the message is in the thread's language, for the thread. */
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
/** The largest PDF read; the same limit as a PDF sent to the thread as a file. */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;
// A page over this is cut before it is decoded; the text kept from it is far shorter anyway.
const MAX_BODY_BYTES = 3_000_000;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 10_000;

/**
 * Reads a public web page over HTTP(S) and extracts its text, or returns a PDF's bytes whole, for the conversation
 * tool `web_search`'s `read`. The text is cut at {@link MAX_TEXT_LENGTH} characters, and a PDF over {@link MAX_PDF_BYTES} is
 * refused.
 *
 * It reads only what a person asked for, one page at a time, so robots.txt is not consulted, as with other
 * user-triggered fetchers; it says what it is in {@link PAGE_READER_USER_AGENT} and gives up on a page that refuses
 * it (401, 403, 429 or a bot challenge) rather than retrying or posing as a browser. Hosts that are not public
 * (`localhost`, IP literals, `.local`, `.internal`) and URLs with credentials are refused, at every redirect too.
 *
 * @feature web_search
 */
export class WebPageReader implements PageReader {
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param options `fetch` defaults to the global one; tests pass a fake. `locale` is the thread's language,
	 *   which the reasons it throws are in.
	 */
	constructor(options: { fetch?: typeof fetch; locale: LocaleSource }) {
		this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = options.locale;
	}

	async read(
		url: string,
		options: { blockedHosts?: string[] } = {},
	): Promise<WebPage | WebPdf> {
		const words = webPageWords(this.#locale());
		const blocked = new Set((options.blockedHosts ?? []).map(normalizeHost));
		let target = checkUrl(url, blocked, words);
		for (let hop = 0; ; hop++) {
			let response: Response;
			try {
				response = await this.#fetch(target.toString(), {
					method: "GET",
					redirect: "manual",
					headers: {
						"User-Agent": PAGE_READER_USER_AGENT,
						Accept:
							"text/html,application/xhtml+xml,text/plain;q=0.9,application/pdf;q=0.8,*/*;q=0.1",
						"Accept-Language": "ja,en;q=0.8",
					},
					signal: AbortSignal.timeout(TIMEOUT_MS),
				});
			} catch (error) {
				console.warn(`fetching ${target} failed`, error);
				throw new WebPageError(words.unreachable);
			}
			if (response.status >= 300 && response.status < 400) {
				const location = response.headers.get("Location");
				if (location === null || hop >= MAX_REDIRECTS) {
					throw new WebPageError(words.tooManyRedirects);
				}
				target = checkUrl(new URL(location, target).toString(), blocked, words);
				continue;
			}
			return await pageOf(response, target, words);
		}
	}
}

function checkUrl(
	raw: string,
	blocked: ReadonlySet<string>,
	words: WebPageWords,
): URL {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new WebPageError(words.malformedUrl);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new WebPageError(words.notHttp);
	}
	if (url.username !== "" || url.password !== "") {
		throw new WebPageError(words.credentials);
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
		throw new WebPageError(words.privateHost);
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

async function pageOf(
	response: Response,
	url: URL,
	words: WebPageWords,
): Promise<WebPage | WebPdf> {
	if (!response.ok) {
		throw new WebPageError(statusMessage(response, words));
	}
	const contentType = (
		response.headers.get("Content-Type") ?? ""
	).toLowerCase();
	const mime = contentType.split(";")[0]?.trim() ?? "";
	const html = mime === "text/html" || mime === "application/xhtml+xml";
	if (mime === "application/pdf") {
		return await pdfOf(response, url, words);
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
		throw new WebPageError(words.unsupportedType(mime));
	}
	const { bytes, cut } = await readBody(response, MAX_BODY_BYTES);
	const decoded = decode(bytes, charsetOf(contentType, bytes, html), words);
	const extracted = html
		? htmlText(decoded)
		: { title: null, text: decoded.trim() };
	if (extracted.text === "") {
		throw new WebPageError(words.noText);
	}
	const truncated = cut || extracted.text.length > MAX_TEXT_LENGTH;
	return {
		url: url.toString(),
		title: extracted.title,
		text: extracted.text.slice(0, MAX_TEXT_LENGTH),
		truncated,
	};
}

async function pdfOf(
	response: Response,
	url: URL,
	words: WebPageWords,
): Promise<WebPdf> {
	const tooLarge = words.pdfTooLarge(`${MAX_PDF_BYTES / (1024 * 1024)} MB`);
	const length = Number(response.headers.get("Content-Length") ?? "");
	if (Number.isFinite(length) && length > MAX_PDF_BYTES) {
		await response.body?.cancel();
		throw new WebPageError(tooLarge);
	}
	// One byte past the limit tells a file of exactly the limit from a longer one.
	const { bytes, cut } = await readBody(response, MAX_PDF_BYTES + 1);
	if (cut) {
		throw new WebPageError(tooLarge);
	}
	// The Messages API fails the whole request on a document that is not a PDF, such as an error page sent as
	// application/pdf; the PDF format lets the header come anywhere in the first 1024 bytes.
	const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
	if (!head.includes("%PDF-")) {
		throw new WebPageError(words.notPdf);
	}
	return { url: url.toString(), pdf: bytes };
}

function statusMessage(response: Response, words: WebPageWords): string {
	const status = response.status;
	if (
		status === 401 ||
		status === 403 ||
		status === 429 ||
		response.headers.get("cf-mitigated") === "challenge"
	) {
		return words.refused(status);
	}
	if (status === 404 || status === 410) {
		return words.notFound(status);
	}
	return words.failed(status);
}

/**
 * Reads `response`'s body, stopping once it reaches `maxBytes`.
 *
 * @returns At most `maxBytes` bytes, and whether the body was cut there.
 */
async function readBody(
	response: Response,
	maxBytes: number,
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
		if (size >= maxBytes) {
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
	return { bytes: bytes.subarray(0, maxBytes), cut };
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

function decode(
	bytes: Uint8Array,
	charset: string,
	words: WebPageWords,
): string {
	let decoder: TextDecoder;
	try {
		decoder = new TextDecoder(charset);
	} catch {
		throw new WebPageError(words.unsupportedCharset(charset));
	}
	return decoder.decode(bytes);
}
