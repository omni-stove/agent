import type { ChatUser } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import { decodeEntities } from "./gmail";

/**
 * Why Gmail could not be read or a draft saved, as far as what to tell the user depends on it.
 *
 * - `notLinked`: the user has not linked a Google account.
 * - `readScopeMissing`: the link cannot read mail (no `gmail.readonly`), or Google says so.
 * - `composeScopeMissing`: the link cannot save drafts (no `gmail.compose`), or Google says so.
 * - `messageNotFound`: the message (or thread) asked for is not in the mailbox, or its id is malformed.
 * - `unauthorized`: Google refused the access token.
 * - `rateLimited`, `apiDisabled`: Google's rate limit, or the Gmail API is not enabled on the project.
 * - `unreachable`: the Gmail API could not be called.
 * - `failed`: Google failed or answered something that cannot be read.
 */
export type GmailDraftsFailure =
	| "notLinked"
	| "readScopeMissing"
	| "composeScopeMissing"
	| "messageNotFound"
	| "unauthorized"
	| "rateLimited"
	| "apiDisabled"
	| "unreachable"
	| "failed";

/** Raised when Gmail could not be read or a draft saved; `kind` says why, the original error is its `cause`. */
export class GmailDraftsError extends Error {
	readonly kind: GmailDraftsFailure;

	constructor(
		kind: GmailDraftsFailure,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = "GmailDraftsError";
		this.kind = kind;
	}
}

/** The linked Google accounts Gmail is used with: `D1GoogleCredentials` in the Worker, a fake in tests. */
export interface GmailLinks {
	/** Returns the address and the granted scopes (space-separated) of `user`'s link, or `null` without one. */
	find(user: ChatUser): Promise<{ googleEmail: string; scopes: string } | null>;
	/**
	 * Returns a fresh access token for `user`, or `null` when they have not linked.
	 *
	 * @throws {ReferenceReadError} When the token cannot be had, with a reason for the thread.
	 */
	accessToken(user: ChatUser): Promise<string | null>;
}

/** A header of a message as Gmail's API answers it. */
export interface MessageHeader {
	name?: string;
	value?: string;
}

/** A MIME part of a message read with `format=full`, as far as it is read here. */
export interface MessagePart {
	mimeType?: string;
	filename?: string;
	headers?: MessageHeader[];
	body?: { data?: string; attachmentId?: string };
	parts?: MessagePart[];
}

/** Gmail's ids are hexadecimal; anything else is refused before it reaches a URL. */
export const GMAIL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Returns a fresh access token for `user` from `links`.
 *
 * @throws {GmailDraftsError} `notLinked` when the user unlinked after their link was read.
 * @throws {ReferenceReadError} When the token cannot be had.
 */
export async function gmailToken(
	links: GmailLinks,
	user: ChatUser,
): Promise<string> {
	const token = await links.accessToken(user);
	// The user unlinked between reading the link and refreshing its token.
	if (token === null) {
		throw new GmailDraftsError("notLinked", "no Google link");
	}
	return token;
}

/**
 * Calls the Gmail API with `token` and returns its JSON object, classifying a failure as a {@link GmailDraftsError}.
 *
 * @param method The API method's name (`messages.get`…), for the error's message.
 * @param scopeMissing What Google saying the token lacks a scope is reported as.
 * @param missingIsNull Whether 404 (and 400, which Gmail answers for an id it cannot parse) is `null` rather
 *   than a failure.
 * @throws {GmailDraftsError} When the API cannot be called, refuses, or answers something other than an object.
 */
export async function callGmailApi<T>(
	fetcher: typeof fetch,
	url: URL,
	token: string,
	method: string,
	init: RequestInit,
	scopeMissing: GmailDraftsFailure,
	missingIsNull = false,
): Promise<T | null> {
	const headers = new Headers(init.headers);
	headers.set("Authorization", `Bearer ${token}`);
	let response: Response;
	try {
		response = await fetcher(url.toString(), { ...init, headers });
	} catch (error) {
		throw new GmailDraftsError(
			"unreachable",
			`Gmail API ${method} could not be called`,
			{ cause: error },
		);
	}
	if (!response.ok) {
		if (
			missingIsNull &&
			(response.status === 404 || response.status === 400)
		) {
			return null;
		}
		const reason = await errorReason(response);
		const failure = classifyGoogleFailure(response.status, reason);
		const message = `Gmail API ${method} failed: ${response.status} ${
			reason ?? failure
		}`;
		switch (failure) {
			case "insufficientScope":
				throw new GmailDraftsError(scopeMissing, message);
			case "unauthorized":
			case "rateLimited":
			case "apiDisabled":
				throw new GmailDraftsError(failure, message);
			default:
				throw new GmailDraftsError("failed", message);
		}
	}
	try {
		const body = (await response.json()) as T | null;
		if (body === null || typeof body !== "object") {
			throw new TypeError(`not an object: ${JSON.stringify(body)}`);
		}
		return body;
	} catch (error) {
		throw new GmailDraftsError(
			"failed",
			`Gmail API ${method} answered without a JSON object`,
			{ cause: error },
		);
	}
}

/** Returns the value of the header `name` (case-insensitive) in `headers`, `""` when there is none. */
export function headerValue(
	headers: readonly MessageHeader[],
	name: string,
): string {
	const lower = name.toLowerCase();
	return (
		headers.find((entry) => entry.name?.toLowerCase() === lower)?.value ?? ""
	);
}

/**
 * Returns the body of `payload` as written: its first unnamed `text/plain` part, else its first unnamed `text/html`
 * part (`html: true`, markup kept), else `null`.
 */
export function bodySource(
	payload: MessagePart | undefined,
): { text: string; html: boolean } | null {
	if (payload === undefined) {
		return null;
	}
	const plain = findPart(payload, "text/plain");
	if (plain !== null) {
		return { text: decodePart(plain), html: false };
	}
	const html = findPart(payload, "text/html");
	return html === null ? null : { text: decodePart(html), html: true };
}

/** Returns the text of `payload`'s first `text/plain` part, else of its first `text/html` part, else `null`. */
export function bodyText(payload: MessagePart | undefined): string | null {
	const source = bodySource(payload);
	if (source === null) {
		return null;
	}
	return source.html ? htmlText(source.text) : source.text;
}

/** Returns the names of the attachments of `payload` (its parts with a file name), in the order they come. */
export function attachmentNames(payload: MessagePart | undefined): string[] {
	if (payload === undefined) {
		return [];
	}
	const names: string[] = [];
	const visit = (part: MessagePart) => {
		const name = part.filename ?? "";
		if (name !== "") {
			names.push(name);
		}
		for (const child of part.parts ?? []) {
			visit(child);
		}
	};
	visit(payload);
	return names;
}

// Named parts are skipped: an attached .txt or .html is not the body.
function findPart(part: MessagePart, mimeType: string): MessagePart | null {
	if (
		part.mimeType?.toLowerCase() === mimeType &&
		(part.filename ?? "") === "" &&
		typeof part.body?.data === "string"
	) {
		return part;
	}
	for (const child of part.parts ?? []) {
		const found = findPart(child, mimeType);
		if (found !== null) {
			return found;
		}
	}
	return null;
}

function decodePart(part: MessagePart): string {
	const bytes = decodeBase64Url(part.body?.data ?? "");
	const contentType = headerValue(part.headers ?? [], "Content-Type");
	const charset = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1];
	try {
		return new TextDecoder(charset ?? "utf-8").decode(bytes);
	} catch {
		// A charset the runtime does not know is read as UTF-8 rather than not at all.
		return new TextDecoder("utf-8").decode(bytes);
	}
}

/** Returns the text of the HTML `html`, without its markup, styles and scripts, a line per block. */
export function htmlText(html: string): string {
	return decodeEntities(
		html
			.replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, "")
			.replace(/<br\s*\/?>/gi, "\n")
			.replace(/<\/(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, "\n")
			.replace(/<[^>]*>/g, ""),
	)
		.replace(/[ \t ]+/g, " ")
		.replace(/ *\n */g, "\n")
		.replace(/\n{3,}/g, "\n\n");
}

/** Decodes Gmail's base64url `data`; malformed data is read as no bytes. */
export function decodeBase64Url(data: string): Uint8Array {
	const base64 = data.replaceAll("-", "+").replaceAll("_", "/");
	try {
		return Uint8Array.from(
			atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4)),
			(char) => char.charCodeAt(0),
		);
	} catch {
		return new Uint8Array();
	}
}

/** Returns `text`, cut to `max` characters (code points) with `…` when it is longer, and whether it was cut. */
export function cutText(
	text: string,
	max: number,
): { text: string; truncated: boolean } {
	const chars = [...text];
	return chars.length > max
		? { text: `${chars.slice(0, max).join("")}…`, truncated: true }
		: { text, truncated: false };
}
