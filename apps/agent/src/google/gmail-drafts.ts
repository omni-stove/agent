import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import {
	type GoogleCredentialsDeps,
	googleCredentialsFor,
} from "./credentials";
import {
	decodeEntities,
	GMAIL_MESSAGES_URL,
	GMAIL_READONLY_SCOPE,
	grantsMailSearch,
} from "./gmail";
import { encodeBase64Url } from "./keys";
import { googleWords } from "./messages";

/** Gmail's `users.drafts` collection of the linked account; `create` is a POST to it. */
export const GMAIL_DRAFTS_URL =
	"https://gmail.googleapis.com/gmail/v1/users/me/drafts";

/** The narrowest OAuth scope that lets `users.drafts.create` save a draft, without being able to send one. */
export const GMAIL_COMPOSE_SCOPE =
	"https://www.googleapis.com/auth/gmail.compose";

/** The most messages {@link GoogleGmailDrafts.search} returns. */
export const MAX_FOUND_MESSAGES = 10;

/** The most characters of a message's body {@link GoogleGmailDrafts.search} returns; the rest is cut. */
export const MAX_BODY_LENGTH = 2000;

// gmail.compose cannot read a message, so a reply also needs one of these to read the headers it answers.
const READ_SCOPES = new Set([
	GMAIL_READONLY_SCOPE,
	"https://www.googleapis.com/auth/gmail.metadata",
	"https://www.googleapis.com/auth/gmail.modify",
	"https://mail.google.com/",
]);

const COMPOSE_SCOPES = new Set([
	GMAIL_COMPOSE_SCOPE,
	"https://www.googleapis.com/auth/gmail.modify",
	"https://mail.google.com/",
]);

// Gmail's ids are hexadecimal; anything else is refused before it reaches a URL.
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// RFC 2047 caps an encoded word at 75 characters; 45 bytes are 60 in base64, plus `=?UTF-8?B?` and `?=`.
const ENCODED_WORD_BYTES = 45;

// RFC 5322's limit on a line, CRLF excluded.
const MAX_LINE_LENGTH = 998;

/** A message found by {@link GoogleGmailDrafts.search}. */
export interface FoundGmailMessage {
	/** Gmail's message id, for {@link GoogleGmailDrafts.draftReply}. */
	id: string;
	threadId: string;
	/** The `Subject` header, `""` when the message has none. */
	subject: string;
	/** The `From` header as written, `""` when the message has none. */
	from: string;
	/** When Gmail received the message (`internalDate`), in Unix epoch milliseconds. */
	receivedAt: number;
	/**
	 * The text of the body: its `text/plain` part, else its `text/html` part without the markup, else Gmail's
	 * excerpt; cut to {@link MAX_BODY_LENGTH} characters.
	 */
	body: string;
	/** Whether {@link body} was cut. */
	bodyTruncated: boolean;
}

/** A reply saved as a draft by {@link GoogleGmailDrafts.draftReply}. */
export interface GmailReplyDraft {
	/** Gmail's draft id. */
	draftId: string;
	/** The id of the draft's message. */
	messageId: string;
	/** The draft's subject (`Re: ` and the original's). */
	subject: string;
	/** The URL that opens the draft in Gmail, in the linked account. */
	url: string;
}

/**
 * Why Gmail could not be searched or a draft saved, as far as what to tell the user depends on it.
 *
 * - `notLinked`: the user has not linked a Google account.
 * - `readScopeMissing`: the link cannot read mail (no `gmail.readonly`), or Google says so.
 * - `composeScopeMissing`: the link cannot save drafts (no `gmail.compose`), or Google says so.
 * - `messageNotFound`: the message to reply to is not in the mailbox, or its id is malformed.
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

/** Raised when Gmail could not be searched or a draft saved; `kind` says why, the original error is its `cause`. */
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

/** A MIME part of `users.messages.get` with `format=full`, as far as it is read here. */
interface MessagePart {
	mimeType?: string;
	filename?: string;
	headers?: MessageHeader[];
	body?: { data?: string };
	parts?: MessagePart[];
}

/** `users.messages.get`'s answer, as far as it is read here. */
interface MessageResponse {
	id?: string;
	threadId?: string;
	snippet?: string;
	internalDate?: string;
	payload?: MessagePart;
}

/** `users.messages.list`'s answer, as far as it is read here. */
interface MessageListResponse {
	messages?: { id?: string }[];
}

/** `users.drafts.create`'s answer, as far as it is read here. */
interface DraftResponse {
	id?: string;
	message?: { id?: string; threadId?: string };
}

/** The headers of a reply to a message, for {@link replyMime}. */
export interface ReplyHeaders {
	/** The `To` header: the addresses to answer, as written in the original's `Reply-To`, `From` or `To`. */
	to: string;
	subject: string;
	/** The original's `Message-ID` (`<…>`), or `null` when it has none. */
	inReplyTo: string | null;
	/** The ids of `References` (`<…>` each), oldest first, the original's own last. */
	references: string[];
}

/**
 * Searches the mailbox of the Google account a user linked and saves replies to its messages as drafts, with
 * Gmail's `users.messages.list`, `users.messages.get` and `users.drafts.create`. Nothing is ever sent.
 *
 * Needs `gmail.readonly` on the link to search, and `gmail.compose` as well to save a draft (or a broader Gmail
 * scope), and the Gmail API enabled on the Google Cloud project.
 */
export class GoogleGmailDrafts {
	readonly #links: GmailLinks;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Gmail API. */
	constructor(deps: { links: GmailLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns the messages that match the Gmail search `query` (as typed in Gmail's search box), newest first as
	 * Gmail lists them, at most {@link MAX_FOUND_MESSAGES}. A message deleted while it is read is left out.
	 *
	 * @throws {RangeError} When `query` is blank.
	 * @throws {GmailDraftsError} `notLinked`, `readScopeMissing`, or a failure of the Gmail API.
	 * @throws {ReferenceReadError} When the link's access token cannot be had.
	 */
	async search(user: ChatUser, query: string): Promise<FoundGmailMessage[]> {
		const q = query.trim();
		if (q === "") {
			throw new RangeError("the Gmail search is empty");
		}
		const link = await this.#links.find(user);
		if (link === null) {
			throw new GmailDraftsError("notLinked", "no Google link");
		}
		if (!grantsMailSearch(link.scopes)) {
			throw new GmailDraftsError(
				"readScopeMissing",
				"the Google link cannot search mail",
			);
		}
		const token = await this.#token(user);

		const listUrl = new URL(GMAIL_MESSAGES_URL);
		listUrl.searchParams.set("q", q);
		listUrl.searchParams.set("maxResults", String(MAX_FOUND_MESSAGES));
		const list = await this.#json<MessageListResponse>(
			listUrl,
			token,
			"messages.list",
			{ method: "GET" },
			"readScopeMissing",
		);
		const ids = (list?.messages ?? [])
			.map((entry) => entry.id)
			.filter((id): id is string => typeof id === "string" && id !== "")
			.slice(0, MAX_FOUND_MESSAGES);

		const found = await Promise.all(
			ids.map(async (id) => {
				const url = new URL(`${GMAIL_MESSAGES_URL}/${encodeURIComponent(id)}`);
				url.searchParams.set("format", "full");
				const message = await this.#json<MessageResponse>(
					url,
					token,
					"messages.get",
					{ method: "GET" },
					"readScopeMissing",
					true,
				);
				return message === null ? null : foundMessage(id, message);
			}),
		);
		return found.filter(
			(message): message is FoundGmailMessage => message !== null,
		);
	}

	/**
	 * Returns the Gmail thread id of the message `messageId`, for answering it: the link has to be able to read mail
	 * and save drafts, as the reply is read from the thread and saved as a draft of it later.
	 *
	 * @throws {GmailDraftsError} `notLinked`, `readScopeMissing`, `composeScopeMissing` (checked before Google is
	 *   called), `messageNotFound`, or a failure of the Gmail API.
	 * @throws {ReferenceReadError} When the link's access token cannot be had.
	 */
	async threadToAnswer(user: ChatUser, messageId: string): Promise<string> {
		const link = await this.#links.find(user);
		if (link === null) {
			throw new GmailDraftsError("notLinked", "no Google link");
		}
		if (!grantsMailRead(link.scopes)) {
			throw new GmailDraftsError(
				"readScopeMissing",
				"the Google link cannot read mail",
			);
		}
		if (!grantsMailCompose(link.scopes)) {
			throw new GmailDraftsError(
				"composeScopeMissing",
				"the Google link cannot save drafts",
			);
		}
		if (!MESSAGE_ID.test(messageId)) {
			throw new GmailDraftsError(
				"messageNotFound",
				`not a Gmail message id: ${JSON.stringify(messageId)}`,
			);
		}
		const token = await this.#token(user);
		const url = new URL(
			`${GMAIL_MESSAGES_URL}/${encodeURIComponent(messageId)}`,
		);
		url.searchParams.set("format", "minimal");
		const message = await this.#json<MessageResponse>(
			url,
			token,
			"messages.get",
			{ method: "GET" },
			"readScopeMissing",
			true,
		);
		if (message === null) {
			throw new GmailDraftsError(
				"messageNotFound",
				`Gmail has no message ${messageId}`,
			);
		}
		const threadId = message.threadId;
		if (typeof threadId !== "string" || threadId === "") {
			throw new GmailDraftsError(
				"failed",
				"Gmail API messages.get answered without the thread's id",
			);
		}
		return threadId;
	}

	/**
	 * Saves `body` (plain text) as a draft of a reply to the message `messageId`, in its thread: addressed to its
	 * `Reply-To`, else its `From` (its `To` when the user sent it themself), with `Re: ` and its subject, and with
	 * `In-Reply-To` and `References` that point at it. The draft is not sent.
	 *
	 * Not idempotent: calling it again after a failure that happened once Gmail had saved the draft saves a second.
	 *
	 * @throws {GmailDraftsError} `notLinked`, `readScopeMissing`, `composeScopeMissing` (checked before Google is
	 *   called, so a user who unchecked `gmail.compose` is told to link again), `messageNotFound`, or a failure of
	 *   the Gmail API.
	 * @throws {ReferenceReadError} When the link's access token cannot be had.
	 */
	async draftReply(
		user: ChatUser,
		input: { messageId: string; body: string },
	): Promise<GmailReplyDraft> {
		const link = await this.#links.find(user);
		if (link === null) {
			throw new GmailDraftsError("notLinked", "no Google link");
		}
		if (!grantsMailRead(link.scopes)) {
			throw new GmailDraftsError(
				"readScopeMissing",
				"the Google link cannot read mail",
			);
		}
		if (!grantsMailCompose(link.scopes)) {
			throw new GmailDraftsError(
				"composeScopeMissing",
				"the Google link cannot save drafts",
			);
		}
		if (!MESSAGE_ID.test(input.messageId)) {
			throw new GmailDraftsError(
				"messageNotFound",
				`not a Gmail message id: ${JSON.stringify(input.messageId)}`,
			);
		}
		const token = await this.#token(user);

		const getUrl = new URL(
			`${GMAIL_MESSAGES_URL}/${encodeURIComponent(input.messageId)}`,
		);
		getUrl.searchParams.set("format", "metadata");
		for (const name of [
			"Subject",
			"From",
			"Reply-To",
			"To",
			"Message-ID",
			"References",
		]) {
			getUrl.searchParams.append("metadataHeaders", name);
		}
		const original = await this.#json<MessageResponse>(
			getUrl,
			token,
			"messages.get",
			{ method: "GET" },
			"readScopeMissing",
			true,
		);
		if (original === null) {
			throw new GmailDraftsError(
				"messageNotFound",
				`Gmail has no message ${input.messageId}`,
			);
		}
		const threadId = original.threadId;
		if (typeof threadId !== "string" || threadId === "") {
			throw new GmailDraftsError(
				"failed",
				"Gmail API messages.get answered without the thread's id",
			);
		}
		const headers = replyHeaders(
			original.payload?.headers ?? [],
			link.googleEmail,
		);
		if (headers.to === "") {
			throw new GmailDraftsError(
				"failed",
				`Gmail message ${input.messageId} names no one to reply to`,
			);
		}

		const draft = await this.#json<DraftResponse>(
			new URL(GMAIL_DRAFTS_URL),
			token,
			"drafts.create",
			{
				method: "POST",
				headers: { "Content-Type": "application/json; charset=UTF-8" },
				body: JSON.stringify({
					message: {
						raw: encodeBase64Url(
							new TextEncoder().encode(replyMime(headers, input.body)),
						),
						threadId,
					},
				}),
			},
			"composeScopeMissing",
		);
		const draftId = draft?.id;
		const messageId = draft?.message?.id;
		if (
			typeof draftId !== "string" ||
			draftId === "" ||
			typeof messageId !== "string" ||
			messageId === ""
		) {
			throw new GmailDraftsError(
				"failed",
				"Gmail API drafts.create answered without the draft's ids",
			);
		}
		return {
			draftId,
			messageId,
			subject: headers.subject,
			url: gmailDraftUrl(link.googleEmail, messageId),
		};
	}

	async #token(user: ChatUser): Promise<string> {
		const token = await this.#links.accessToken(user);
		// The user unlinked between reading the link and refreshing its token.
		if (token === null) {
			throw new GmailDraftsError("notLinked", "no Google link");
		}
		return token;
	}

	/**
	 * Calls the Gmail API and returns its JSON object.
	 *
	 * @param scopeMissing What Google saying the token lacks a scope is reported as.
	 * @param missingIsNull Whether 404 (and 400, which Gmail answers for an id it cannot parse) is `null` rather
	 *   than a failure.
	 */
	async #json<T>(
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
			response = await this.#fetch(url.toString(), { ...init, headers });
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
}

/**
 * Returns the {@link GoogleGmailDrafts} over the users' links in D1 (`D1GoogleCredentials`), built on the first
 * call, so that a Worker without the Google secrets, or with a malformed `GOOGLE_TOKEN_KEY`, refuses only Gmail,
 * with a reason in the thread's language.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Gmail API, and `locale` is also the
 *   language of the reasons given when the credentials cannot be built.
 */
export function googleGmailDraftsFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): GoogleGmailDrafts {
	let credentials: ReturnType<typeof googleCredentialsFor> | undefined;
	const built = async () => {
		credentials ??= googleCredentialsFor(env, deps);
		let links: Awaited<ReturnType<typeof googleCredentialsFor>>;
		try {
			links = await credentials;
		} catch (error) {
			console.error("GOOGLE_TOKEN_KEY cannot be used", error);
			throw new ReferenceReadError(googleWords(deps.locale()).tokenKeyBroken);
		}
		if (links === null) {
			throw new ReferenceReadError(
				googleWords(deps.locale()).readNotConfigured,
			);
		}
		return links;
	};
	return new GoogleGmailDrafts({
		links: {
			async find(user) {
				return (await built()).find(user);
			},
			async accessToken(user) {
				return (await built()).accessToken(user);
			},
		},
		fetch: deps.fetch,
	});
}

/** Whether the space-separated `scopes` of a Google link include one that reads a message's headers. */
export function grantsMailRead(scopes: string): boolean {
	return scopes.split(/\s+/).some((scope) => READ_SCOPES.has(scope));
}

/** Whether the space-separated `scopes` of a Google link include one that saves drafts. */
export function grantsMailCompose(scopes: string): boolean {
	return scopes.split(/\s+/).some((scope) => COMPOSE_SCOPES.has(scope));
}

/**
 * Returns the URL that opens the draft whose message is `messageId` in Gmail, signed in as `googleEmail` so that a
 * browser signed in to several Google accounts opens the linked one.
 */
export function gmailDraftUrl(googleEmail: string, messageId: string): string {
	const url = new URL("https://mail.google.com/mail/");
	url.searchParams.set("authuser", googleEmail);
	url.hash = `drafts?compose=${encodeURIComponent(messageId)}`;
	return url.href;
}

/**
 * Returns the headers of a reply to the message whose headers are `headers`, sent from `ownAddress`: to its
 * `Reply-To`, else its `From`, or its `To` when `From` is `ownAddress`; `Re: ` and its subject unless it already
 * starts with one; and its `Message-ID` as `In-Reply-To` and at the end of its `References`.
 */
export function replyHeaders(
	headers: readonly MessageHeader[],
	ownAddress: string,
): ReplyHeaders {
	const header = (name: string) =>
		oneLine(
			headers.find((entry) => entry.name?.toLowerCase() === name.toLowerCase())
				?.value ?? "",
		);
	const from = header("From");
	const fromSelf =
		ownAddress !== "" &&
		splitAddresses(from).some(
			(address) => bareAddress(address) === ownAddress.toLowerCase(),
		);
	const to = header("Reply-To") || (fromSelf ? header("To") : "") || from;
	const subject = header("Subject");
	const messageId = messageIds(header("Message-ID")).at(-1) ?? null;
	const references = messageIds(header("References"));
	if (messageId !== null && references.at(-1) !== messageId) {
		references.push(messageId);
	}
	return {
		to,
		subject: /^re\s*:/i.test(subject) ? subject : `Re: ${subject}`.trimEnd(),
		inReplyTo: messageId,
		references,
	};
}

/**
 * Returns the RFC 5322 message of a reply with `headers` and the plain-text `body`, for `drafts.create`'s `raw`:
 * UTF-8, the body in base64, non-ASCII header text in RFC 2047 encoded words, CRLF line ends. `From` is left to
 * Gmail, which fills in the linked account.
 */
export function replyMime(headers: ReplyHeaders, body: string): string {
	const lines = [
		`To: ${encodeAddressList(headers.to)}`,
		`Subject: ${encodeText(headers.subject)}`,
	];
	if (headers.inReplyTo !== null) {
		lines.push(`In-Reply-To: ${headers.inReplyTo}`);
	}
	if (headers.references.length > 0) {
		lines.push(foldIds("References", headers.references));
	}
	lines.push(
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=UTF-8",
		"Content-Transfer-Encoding: base64",
		"",
		wrap(
			encodeBase64(new TextEncoder().encode(body.replace(/\r?\n/g, "\r\n"))),
		),
	);
	return lines.join("\r\n");
}

function foundMessage(id: string, message: MessageResponse): FoundGmailMessage {
	const headers = message.payload?.headers ?? [];
	const header = (name: string) =>
		headers.find((entry) => entry.name?.toLowerCase() === name.toLowerCase())
			?.value ?? "";
	const receivedAt = Number(message.internalDate);
	if (message.internalDate === undefined || !Number.isFinite(receivedAt)) {
		throw new GmailDraftsError(
			"failed",
			`Gmail API messages.get answered an unreadable internalDate: ${message.internalDate}`,
		);
	}
	const text =
		bodyText(message.payload) ?? decodeEntities(message.snippet ?? "");
	const chars = [...text.trim()];
	const truncated = chars.length > MAX_BODY_LENGTH;
	return {
		id,
		threadId: message.threadId ?? "",
		subject: header("Subject"),
		from: header("From"),
		receivedAt,
		body: truncated
			? `${chars.slice(0, MAX_BODY_LENGTH).join("")}…`
			: chars.join(""),
		bodyTruncated: truncated,
	};
}

/** Returns the text of `payload`'s first `text/plain` part, else of its first `text/html` part, else `null`. */
function bodyText(payload: MessagePart | undefined): string | null {
	if (payload === undefined) {
		return null;
	}
	const plain = findPart(payload, "text/plain");
	if (plain !== null) {
		return decodePart(plain);
	}
	const html = findPart(payload, "text/html");
	return html === null ? null : htmlText(decodePart(html));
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
	const contentType =
		part.headers?.find((entry) => entry.name?.toLowerCase() === "content-type")
			?.value ?? "";
	const charset = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1];
	try {
		return new TextDecoder(charset ?? "utf-8").decode(bytes);
	} catch {
		// A charset the runtime does not know is read as UTF-8 rather than not at all.
		return new TextDecoder("utf-8").decode(bytes);
	}
}

function htmlText(html: string): string {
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

// A header value read back from Gmail is put into a header of the reply; a line break in it would add headers.
function oneLine(value: string): string {
	return value.replace(/[\r\n]+[ \t]*/g, " ").trim();
}

function messageIds(value: string): string[] {
	return value.match(/<[^<>\s]+>/g) ?? [];
}

/** Splits an address list at its commas, but not at those inside a quoted name or an angle-bracketed address. */
function splitAddresses(list: string): string[] {
	const addresses: string[] = [];
	let current = "";
	let quoted = false;
	let angled = false;
	for (let index = 0; index < list.length; index += 1) {
		const char = list[index];
		if (char === "\\" && quoted) {
			current += char + (list[index + 1] ?? "");
			index += 1;
			continue;
		}
		if (char === '"') {
			quoted = !quoted;
		} else if (!quoted && char === "<") {
			angled = true;
		} else if (!quoted && char === ">") {
			angled = false;
		} else if (char === "," && !quoted && !angled) {
			addresses.push(current.trim());
			current = "";
			continue;
		}
		current += char;
	}
	addresses.push(current.trim());
	return addresses.filter((address) => address !== "");
}

function bareAddress(address: string): string {
	return (/<([^<>]+)>/.exec(address)?.[1] ?? address).trim().toLowerCase();
}

// Gmail may answer a header's encoded words decoded, and a header cannot carry the raw non-ASCII name back.
function encodeAddressList(list: string): string {
	return splitAddresses(list)
		.map((address) => {
			if (isAscii(address)) {
				return address;
			}
			const named = /^(.*?)\s*<([^<>]+)>$/.exec(address);
			if (named === null) {
				return address;
			}
			const name = named[1]
				.trim()
				.replace(/^"(.*)"$/, "$1")
				.replace(/\\(.)/g, "$1");
			return `${encodeWords(name)} <${named[2].trim()}>`;
		})
		.join(", ");
}

function encodeText(text: string): string {
	return isAscii(text) && text.length <= MAX_LINE_LENGTH - "Subject: ".length
		? text
		: encodeWords(text);
}

/** Encodes `text` as RFC 2047 `B` words of UTF-8, splitting between characters, one folded line each. */
function encodeWords(text: string): string {
	const encoder = new TextEncoder();
	const words: string[] = [];
	let chunk: number[] = [];
	for (const char of text) {
		const bytes = encoder.encode(char);
		if (chunk.length + bytes.length > ENCODED_WORD_BYTES) {
			words.push(`=?UTF-8?B?${encodeBase64(new Uint8Array(chunk))}?=`);
			chunk = [];
		}
		chunk.push(...bytes);
	}
	if (chunk.length > 0 || words.length === 0) {
		words.push(`=?UTF-8?B?${encodeBase64(new Uint8Array(chunk))}?=`);
	}
	return words.join("\r\n ");
}

function foldIds(name: string, ids: readonly string[]): string {
	const line = `${name}: ${ids.join(" ")}`;
	return line.length <= MAX_LINE_LENGTH
		? line
		: `${name}: ${ids.join("\r\n ")}`;
}

function isAscii(text: string): boolean {
	return /^[\x20-\x7e]*$/.test(text);
}

function wrap(base64: string): string {
	return base64.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
}

function decodeBase64Url(data: string): Uint8Array {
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
