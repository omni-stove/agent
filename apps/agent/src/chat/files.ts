import type { ThreadFile } from "../types";

/** The only host the bot token is sent to: Slack serves uploaded files' `url_private` from it. */
const SLACK_FILES_HOST = "files.slack.com";

/**
 * Why a thread file could not be downloaded:
 *
 * - `unsupported_url`: the file's URL is not an https URL on files.slack.com, so the bot token is not sent to it.
 * - `forbidden`: Slack refused (401/403/404) or answered its sign-in page, which it does when the bot lacks
 *   `files:read` or cannot see the file.
 * - `too_large`: the file is over the size the caller takes.
 * - `unsupported_type`: the caller does not take the file's MIME type.
 * - `unavailable`: Slack could not be reached or failed.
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

/**
 * Downloads a file attached to a Slack post ({@link ThreadFile}) with the bot token, when a tool needs its bytes.
 * Nothing is kept: the caller hands the bytes on and drops them.
 *
 * Needs the Bot scope `files:read`.
 */
export class SlackFileDownloader {
	readonly #token: string;
	readonly #fetch: typeof fetch;

	/**
	 * @param deps `token` is the bot token (`SLACK_BOT_TOKEN`); `fetch` defaults to the global one, tests pass a
	 *   fake.
	 */
	constructor(deps: { token: string; fetch?: typeof fetch }) {
		this.#token = deps.token;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Downloads `file`.
	 *
	 * @param options `maxBytes` is the largest file taken; `accept` says whether a MIME type is taken. The MIME type
	 *   is Slack's answer's `Content-Type`, or the file's own when the answer has none.
	 * @returns The bytes, the file's name and its MIME type (without parameters).
	 * @throws {ThreadFileError} When the file cannot be downloaded or is not taken; see {@link ThreadFileErrorKind}.
	 */
	async download(
		file: ThreadFile,
		options: { maxBytes: number; accept: (mimeType: string) => boolean },
	): Promise<DownloadedFile> {
		const url = slackFileUrl(file.url);
		if (url === null) {
			throw new ThreadFileError(
				"unsupported_url",
				`「${file.name}」は Slack に上げられたファイルではないため読めません`,
			);
		}
		if (file.size !== null && file.size > options.maxBytes) {
			throw tooLarge(file.name, options.maxBytes);
		}
		let response: Response;
		try {
			response = await this.#fetch(url.toString(), {
				method: "GET",
				headers: { Authorization: `Bearer ${this.#token}` },
				// A redirect could leave files.slack.com with the token; Slack serves the file directly.
				redirect: "manual",
			});
		} catch (error) {
			console.error("downloading a Slack file failed", error);
			throw unavailable(file.name, error);
		}
		if (response.status >= 300 && response.status < 400) {
			const location = response.headers.get("Location");
			console.warn(
				`Slack redirected a file download to ${location === null ? "nowhere" : (URL.parse(location, url)?.host ?? "an invalid URL")}`,
			);
		}
		if (
			response.status === 401 ||
			response.status === 403 ||
			response.status === 404 ||
			(response.status >= 300 && response.status < 400)
		) {
			await response.body?.cancel();
			throw forbidden(file.name);
		}
		if (!response.ok) {
			await response.body?.cancel();
			console.error(`Slack answered ${response.status} for a file`);
			throw unavailable(file.name);
		}
		const mimeType =
			mediaType(response.headers.get("Content-Type")) ??
			mediaType(file.mimeType) ??
			"application/octet-stream";
		if (mimeType === "text/html") {
			await response.body?.cancel();
			throw forbidden(file.name);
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
		const bytes = await readAtMost(response, options.maxBytes, file.name);
		return { bytes, name: file.name, mimeType };
	}
}

/** Returns `raw` as a URL when it is https on {@link SLACK_FILES_HOST}, or `null`. */
function slackFileUrl(raw: string): URL | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	return url.protocol === "https:" &&
		url.hostname === SLACK_FILES_HOST &&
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
		console.error("reading a Slack file failed", error);
		throw unavailable(name, error);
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

function forbidden(name: string): ThreadFileError {
	return new ThreadFileError(
		"forbidden",
		`「${name}」を Slack から読めませんでした。管理者に Slack アプリへ files:read の権限があるか確かめてもらってください`,
	);
}

function unavailable(name: string, cause?: unknown): ThreadFileError {
	return new ThreadFileError(
		"unavailable",
		`「${name}」を Slack から取得できませんでした。しばらくしてからやり直してください`,
		cause === undefined ? undefined : { cause },
	);
}
