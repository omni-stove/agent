import type { LocaleSource } from "../i18n/locale";
import type { ThreadFile } from "../types";
import { type ThreadFileWords, threadFileWords } from "./files-messages";

/** The only host the bot token is sent to: Slack serves uploaded files' `url_private` from it. */
const SLACK_FILES_HOST = "files.slack.com";

/**
 * The hosts Discord serves attachments from. Their URLs are signed, so they are fetched without a token; the hosts
 * are still checked, so that a URL in a post cannot make the Worker fetch an arbitrary address.
 */
const DISCORD_FILES_HOSTS: readonly string[] = [
	"cdn.discordapp.com",
	"media.discordapp.net",
];

/**
 * Why a thread file could not be downloaded:
 *
 * - `unsupported_url`: the file's URL is not an https URL on the hosts the platform serves its files from
 *   (Slack: files.slack.com; Discord: its CDN), so it is not fetched.
 * - `forbidden`: the platform refused (401/403/404), redirected, or answered a sign-in page. Slack does when the bot
 *   lacks `files:read` or cannot see the file; Discord when the attachment's signed URL has expired.
 * - `too_large`: the file is over the size the caller takes.
 * - `unsupported_type`: the caller does not take the file's MIME type.
 * - `unavailable`: the platform could not be reached or failed.
 */
export type ThreadFileErrorKind =
	| "unsupported_url"
	| "forbidden"
	| "too_large"
	| "unsupported_type"
	| "unavailable";

/** A thread file that could not be downloaded; `message` is in the thread's language, for the user. */
export class ThreadFileError extends Error {
	override readonly name = "ThreadFileError";
	readonly kind: ThreadFileErrorKind;

	constructor(
		kind: ThreadFileErrorKind,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.kind = kind;
	}
}

/** A thread file's bytes, with the name and the MIME type to hand on with them. */
export interface DownloadedFile {
	bytes: Uint8Array;
	name: string;
	mimeType: string;
}

/** What {@link SlackFileDownloader.download} and {@link DiscordFileDownloader.download} take of the caller. */
export interface DownloadOptions {
	/** The largest file taken, in bytes. */
	maxBytes: number;
	/** Whether a MIME type (without parameters) is taken. */
	accept: (mimeType: string) => boolean;
}

/**
 * Downloads a file uploaded to the thread from its chat platform; get one with `threadFileDownloader`, and see
 * {@link SlackFileDownloader.download} or {@link DiscordFileDownloader.download} for how each platform's works.
 */
export interface ThreadFileDownloader {
	download(file: ThreadFile, options: DownloadOptions): Promise<DownloadedFile>;
}

/**
 * Downloads a file attached to a Slack post ({@link ThreadFile}) with the bot token, when a tool needs its bytes.
 * The URL of a file known by its ID alone is asked of `files.info`. Nothing is kept: the caller hands the bytes on and drops them.
 *
 * Needs the Bot scope `files:read`.
 */
export class SlackFileDownloader {
	readonly #token: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `token` is the bot token (`SLACK_BOT_TOKEN`); `fetch` defaults to the global one, tests pass a
	 *   fake. `locale` is the thread's language, which the reasons it throws are in.
	 */
	constructor(deps: {
		token: string;
		fetch?: typeof fetch;
		locale: LocaleSource;
	}) {
		this.#token = deps.token;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale;
	}

	/**
	 * Downloads `file`.
	 *
	 * @param options The size and the MIME types taken. The MIME type is Slack's answer's `Content-Type`, or the
	 *   file's own when the answer has none.
	 * @returns The bytes, the file's name and its MIME type (without parameters).
	 * @throws {ThreadFileError} When the file cannot be downloaded or is not taken; see {@link ThreadFileErrorKind}.
	 */
	async download(
		file: ThreadFile,
		options: DownloadOptions,
	): Promise<DownloadedFile> {
		const words = threadFileWords(this.#locale());
		return downloadThreadFile(
			{
				label: "Slack",
				hosts: [SLACK_FILES_HOST],
				headers: { Authorization: `Bearer ${this.#token}` },
				fetch: this.#fetch,
				words,
				forbidden: words.slackForbidden,
			},
			file.url === "" && file.fileId !== undefined
				? { ...file, url: await this.#urlOf(file.name, file.fileId) }
				: file,
			options,
		);
	}

	async #urlOf(name: string, fileId: string): Promise<string> {
		try {
			const response = await this.#fetch(
				`https://slack.com/api/files.info?${new URLSearchParams({ file: fileId })}`,
				{ headers: { Authorization: `Bearer ${this.#token}` } },
			);
			const body = (await response.json()) as {
				error?: string;
				file?: { url_private?: string };
			};
			if (body.file?.url_private !== undefined) {
				return body.file.url_private;
			}
			throw new Error(`files.info: ${body.error ?? response.status}`);
		} catch (error) {
			console.error("asking Slack for a file's URL failed", error);
			throw unavailable("Slack", name, threadFileWords(this.#locale()), error);
		}
	}
}

/**
 * Downloads a file attached to a Discord post ({@link ThreadFile}) from Discord's CDN, when a tool needs its bytes.
 * The attachment's URL is signed by Discord, so no token is sent with it; once it expired, the post is read with the
 * bot token for a new one. Nothing is kept: the caller hands the bytes on and
 * drops them.
 */
export class DiscordFileDownloader {
	readonly #token: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `token` is the bot token (`DISCORD_BOT_TOKEN`), without which expired URLs are not renewed.
	 *   `fetch` defaults to the global one, tests pass a fake. `locale` is the thread's language, which the reasons it
	 *   throws are in.
	 */
	constructor(deps: {
		token?: string;
		fetch?: typeof fetch;
		locale: LocaleSource;
	}) {
		this.#token = deps.token ?? "";
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale;
	}

	/**
	 * Downloads `file`.
	 *
	 * @param options The size and the MIME types taken. The MIME type is Discord's answer's `Content-Type`, or the
	 *   file's own when the answer has none.
	 * @returns The bytes, the file's name and its MIME type (without parameters).
	 * @throws {ThreadFileError} When the file cannot be downloaded or is not taken; see {@link ThreadFileErrorKind}.
	 */
	async download(
		file: ThreadFile,
		options: DownloadOptions,
	): Promise<DownloadedFile> {
		try {
			return await this.#download(file, options);
		} catch (error) {
			if (!(error instanceof ThreadFileError) || error.kind !== "forbidden") {
				throw error;
			}
			const url = await this.#renewedUrl(file);
			if (url === null) {
				throw error;
			}
			return this.#download({ ...file, url }, options);
		}
	}

	/** Returns the attachment's URL as its post has it now, or `null` when the post cannot be read. */
	async #renewedUrl(file: ThreadFile): Promise<string | null> {
		const path = /^\/attachments\/(\d+)\/(\d+)\//.exec(
			fileUrl(file.url, DISCORD_FILES_HOSTS)?.pathname ?? "",
		);
		if (path === null || file.messageId === undefined || this.#token === "") {
			return null;
		}
		try {
			const response = await this.#fetch(
				`https://discord.com/api/v10/channels/${path[1]}/messages/${encodeURIComponent(file.messageId)}`,
				{ headers: { Authorization: `Bot ${this.#token}` } },
			);
			const body = (await response.json()) as {
				attachments?: { id: string; url: string }[];
			};
			return body.attachments?.find(({ id }) => id === path[2])?.url ?? null;
		} catch (error) {
			console.error("renewing a Discord file's URL failed", error);
			return null;
		}
	}

	#download(
		file: ThreadFile,
		options: DownloadOptions,
	): Promise<DownloadedFile> {
		const words = threadFileWords(this.#locale());
		return downloadThreadFile(
			{
				label: "Discord",
				hosts: DISCORD_FILES_HOSTS,
				headers: {},
				fetch: this.#fetch,
				words,
				forbidden: words.discordForbidden,
			},
			file,
			options,
		);
	}
}

/** Where a platform serves its files from and how to ask for them. */
interface FileSource {
	/** The platform's name, as the user and the logs read it. */
	label: string;
	/** The only hosts fetched, over https. */
	hosts: readonly string[];
	headers: Record<string, string>;
	fetch: typeof fetch;
	/** The words of the thread's language, for the user's messages. */
	words: ThreadFileWords;
	/** The user's message for a file the platform refused. */
	forbidden: (name: string) => string;
}

async function downloadThreadFile(
	source: FileSource,
	file: ThreadFile,
	options: DownloadOptions,
): Promise<DownloadedFile> {
	const { words } = source;
	const url = fileUrl(file.url, source.hosts);
	if (url === null) {
		throw new ThreadFileError(
			"unsupported_url",
			words.foreign(file.name, source.label),
		);
	}
	if (file.size !== null && file.size > options.maxBytes) {
		throw tooLarge(file.name, options.maxBytes, words);
	}
	let response: Response;
	try {
		response = await source.fetch(url.toString(), {
			method: "GET",
			headers: source.headers,
			// A redirect could leave the checked hosts, with the token where there is one; both platforms serve the
			// file directly.
			redirect: "manual",
		});
	} catch (error) {
		console.error(`downloading a ${source.label} file failed`, error);
		throw unavailable(source.label, file.name, words, error);
	}
	if (response.status >= 300 && response.status < 400) {
		const location = response.headers.get("Location");
		console.warn(
			`${source.label} redirected a file download to ${location === null ? "nowhere" : (URL.parse(location, url)?.host ?? "an invalid URL")}`,
		);
	}
	if (
		response.status === 401 ||
		response.status === 403 ||
		response.status === 404 ||
		(response.status >= 300 && response.status < 400)
	) {
		await response.body?.cancel();
		throw forbidden(source, file.name);
	}
	if (!response.ok) {
		await response.body?.cancel();
		console.error(`${source.label} answered ${response.status} for a file`);
		throw unavailable(source.label, file.name, words);
	}
	const mimeType =
		mediaType(response.headers.get("Content-Type")) ??
		mediaType(file.mimeType) ??
		"application/octet-stream";
	if (mimeType === "text/html") {
		await response.body?.cancel();
		throw forbidden(source, file.name);
	}
	if (!options.accept(mimeType)) {
		await response.body?.cancel();
		throw new ThreadFileError(
			"unsupported_type",
			words.unsupportedType(file.name, mimeType),
		);
	}
	const length = Number(response.headers.get("Content-Length"));
	if (Number.isFinite(length) && length > options.maxBytes) {
		await response.body?.cancel();
		throw tooLarge(file.name, options.maxBytes, words);
	}
	const bytes = await readAtMost(
		response,
		options.maxBytes,
		file.name,
		source.label,
		words,
	);
	return { bytes, name: file.name, mimeType };
}

/** Returns `raw` as a URL when it is https on one of `hosts`, without credentials or a port, or `null`. */
function fileUrl(raw: string, hosts: readonly string[]): URL | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	return url.protocol === "https:" &&
		hosts.includes(url.hostname) &&
		url.username === "" &&
		url.password === "" &&
		url.port === ""
		? url
		: null;
}

/** Reads the body, stopping as soon as it passes `maxBytes`, since `Content-Length` may be absent or wrong. */
async function readAtMost(
	response: Response,
	maxBytes: number,
	name: string,
	label: string,
	words: ThreadFileWords,
): Promise<Uint8Array> {
	const reader = response.body?.getReader();
	if (reader === undefined) {
		return new Uint8Array();
	}
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel();
				throw tooLarge(name, maxBytes, words);
			}
			chunks.push(value);
		}
	} catch (error) {
		if (error instanceof ThreadFileError) {
			throw error;
		}
		console.error(`reading a ${label} file failed`, error);
		throw unavailable(label, name, words, error);
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

function mediaType(value: string | null): string | null {
	const type = value?.split(";")[0].trim().toLowerCase() ?? "";
	return type === "" ? null : type;
}

function tooLarge(
	name: string,
	maxBytes: number,
	words: ThreadFileWords,
): ThreadFileError {
	return new ThreadFileError(
		"too_large",
		words.tooLarge(name, Math.floor(maxBytes / (1024 * 1024))),
	);
}

function forbidden(source: FileSource, name: string): ThreadFileError {
	return new ThreadFileError("forbidden", source.forbidden(name));
}

function unavailable(
	label: string,
	name: string,
	words: ThreadFileWords,
	cause?: unknown,
): ThreadFileError {
	return new ThreadFileError(
		"unavailable",
		words.unavailable(name, label),
		cause === undefined ? undefined : { cause },
	);
}
