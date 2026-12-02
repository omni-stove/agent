import { defaultLocale, type LocaleSource } from "../i18n/locale";
import type { ThreadFile } from "../types";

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

/** A thread file that could not be downloaded; `message` is in Japanese, for the user. */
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
 * Downloads a file attached to a Slack post ({@link ThreadFile}) with the bot token, when a tool needs its bytes.
 * Nothing is kept: the caller hands the bytes on and drops them.
 *
 * Needs the Bot scope `files:read`.
 */
export class SlackFileDownloader {
	readonly #token: string;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `token` is the bot token (`SLACK_BOT_TOKEN`); `fetch` defaults to the global one, tests pass a
	 *   fake. `locale` is the language of the reasons it throws; defaults to `ja`.
	 */
	constructor(deps: {
		token: string;
		fetch?: typeof fetch;
		locale?: LocaleSource;
	}) {
		this.#token = deps.token;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale ?? defaultLocale;
	}

	/**
	 * Downloads `file`.
	 *
	 * @param options The size and the MIME types taken. The MIME type is Slack's answer's `Content-Type`, or the
	 *   file's own when the answer has none.
	 * @returns The bytes, the file's name and its MIME type (without parameters).
	 * @throws {ThreadFileError} When the file cannot be downloaded or is not taken; see {@link ThreadFileErrorKind}.
	 */
	download(
		file: ThreadFile,
		options: DownloadOptions,
	): Promise<DownloadedFile> {
		return downloadThreadFile(
			{
				label: "Slack",
				hosts: [SLACK_FILES_HOST],
				headers: { Authorization: `Bearer ${this.#token}` },
				fetch: this.#fetch,
				foreign: (name) =>
					`「${name}」は Slack に上げられたファイルではないため読めません`,
				forbidden: (name) =>
					`「${name}」を Slack から読めませんでした。管理者に Slack アプリへ files:read の権限があるか確かめてもらってください`,
			},
			file,
			options,
		);
	}
}

/**
 * Downloads a file attached to a Discord post ({@link ThreadFile}) from Discord's CDN, when a tool needs its bytes.
 * The attachment's URL is signed by Discord, so no token is sent. Nothing is kept: the caller hands the bytes on and
 * drops them.
 */
export class DiscordFileDownloader {
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `fetch` defaults to the global one, tests pass a fake. `locale` is the language of the reasons it
	 *   throws; defaults to `ja`.
	 */
	constructor(deps: { fetch?: typeof fetch; locale?: LocaleSource } = {}) {
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale ?? defaultLocale;
	}

	/**
	 * Downloads `file`.
	 *
	 * @param options The size and the MIME types taken. The MIME type is Discord's answer's `Content-Type`, or the
	 *   file's own when the answer has none.
	 * @returns The bytes, the file's name and its MIME type (without parameters).
	 * @throws {ThreadFileError} When the file cannot be downloaded or is not taken; see {@link ThreadFileErrorKind}.
	 */
	download(
		file: ThreadFile,
		options: DownloadOptions,
	): Promise<DownloadedFile> {
		return downloadThreadFile(
			{
				label: "Discord",
				hosts: DISCORD_FILES_HOSTS,
				headers: {},
				fetch: this.#fetch,
				foreign: (name) =>
					`「${name}」は Discord に上げられたファイルではないため読めません`,
				forbidden: (name) =>
					`「${name}」を Discord から読めませんでした。ファイルのリンクの期限が切れているかもしれないので、もう一度上げてください`,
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
	/** The user's message for a file whose URL is not on {@link hosts}. */
	foreign: (name: string) => string;
	/** The user's message for a file the platform refused. */
	forbidden: (name: string) => string;
}

async function downloadThreadFile(
	source: FileSource,
	file: ThreadFile,
	options: DownloadOptions,
): Promise<DownloadedFile> {
	const url = fileUrl(file.url, source.hosts);
	if (url === null) {
		throw new ThreadFileError("unsupported_url", source.foreign(file.name));
	}
	if (file.size !== null && file.size > options.maxBytes) {
		throw tooLarge(file.name, options.maxBytes);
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
		throw unavailable(source.label, file.name, error);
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
		throw unavailable(source.label, file.name);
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
			`「${file.name}」（${mimeType}）はこの用途には使えない種類のファイルです`,
		);
	}
	const length = Number(response.headers.get("Content-Length"));
	if (Number.isFinite(length) && length > options.maxBytes) {
		await response.body?.cancel();
		throw tooLarge(file.name, options.maxBytes);
	}
	const bytes = await readAtMost(
		response,
		options.maxBytes,
		file.name,
		source.label,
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
				throw tooLarge(name, maxBytes);
			}
			chunks.push(value);
		}
	} catch (error) {
		if (error instanceof ThreadFileError) {
			throw error;
		}
		console.error(`reading a ${label} file failed`, error);
		throw unavailable(label, name, error);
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

function tooLarge(name: string, maxBytes: number): ThreadFileError {
	return new ThreadFileError(
		"too_large",
		`「${name}」は大きすぎます。${Math.floor(maxBytes / (1024 * 1024))} MB 以下のファイルにしてください`,
	);
}

function forbidden(source: FileSource, name: string): ThreadFileError {
	return new ThreadFileError("forbidden", source.forbidden(name));
}

function unavailable(
	label: string,
	name: string,
	cause?: unknown,
): ThreadFileError {
	return new ThreadFileError(
		"unavailable",
		`「${name}」を ${label} から取得できませんでした。しばらくしてからやり直してください`,
		cause === undefined ? undefined : { cause },
	);
}
