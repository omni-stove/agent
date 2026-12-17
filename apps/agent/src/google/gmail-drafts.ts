import {
	cutText,
	decodeEntities,
	MAX_FOUND_BODY_LENGTH,
	replyHeaders,
	replyMime,
} from "../mail-replies/text";
import { ReferenceReadError } from "../references/types";
import type { ChatUser, Env } from "../types";
import {
	type GoogleCredentialsDeps,
	googleCredentialsFor,
} from "./credentials";
import {
	GMAIL_MESSAGES_URL,
	GMAIL_READONLY_SCOPE,
	grantsMailSearch,
} from "./gmail";
import {
	bodyText,
	callGmailApi,
	GMAIL_ID,
	GmailDraftsError,
	type GmailLinks,
	gmailToken,
	type MessagePart,
} from "./gmail-api";
import { encodeBase64Url } from "./keys";
import { googleWords } from "./messages";

export {
	GmailDraftsError,
	type GmailDraftsFailure,
	type GmailLinks,
	type MessageHeader,
} from "./gmail-api";

/** Gmail's `users.drafts` collection of the linked account; `create` is a POST to it. */
export const GMAIL_DRAFTS_URL =
	"https://gmail.googleapis.com/gmail/v1/users/me/drafts";

/** The narrowest OAuth scope that lets `users.drafts.create` save a draft, without being able to send one. */
export const GMAIL_COMPOSE_SCOPE =
	"https://www.googleapis.com/auth/gmail.compose";

/** The most messages {@link GoogleGmailDrafts.search} returns. */
export const MAX_FOUND_MESSAGES = 10;

/** The most characters of a message's body {@link GoogleGmailDrafts.search} returns; the rest is cut. */
export const MAX_BODY_LENGTH = MAX_FOUND_BODY_LENGTH;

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
		const token = await gmailToken(this.#links, user);

		const listUrl = new URL(GMAIL_MESSAGES_URL);
		listUrl.searchParams.set("q", q);
		listUrl.searchParams.set("maxResults", String(MAX_FOUND_MESSAGES));
		const list = await callGmailApi<MessageListResponse>(
			this.#fetch,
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
				const message = await callGmailApi<MessageResponse>(
					this.#fetch,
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
		if (!GMAIL_ID.test(messageId)) {
			throw new GmailDraftsError(
				"messageNotFound",
				`not a Gmail message id: ${JSON.stringify(messageId)}`,
			);
		}
		const token = await gmailToken(this.#links, user);
		const url = new URL(
			`${GMAIL_MESSAGES_URL}/${encodeURIComponent(messageId)}`,
		);
		url.searchParams.set("format", "minimal");
		const message = await callGmailApi<MessageResponse>(
			this.#fetch,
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
	 * @param options `agentReply` writes `AGENT_REPLY_HEADER` (src/mail-replies/text.ts) with `messageId` in the draft, so that
	 *   `GoogleMailReplies.findReplyDraft` can find it after a failure; the conversation tool `gmail` leaves it out.
	 * @throws {GmailDraftsError} `notLinked`, `readScopeMissing`, `composeScopeMissing` (checked before Google is
	 *   called, so a user who unchecked `gmail.compose` is told to link again), `messageNotFound`, or a failure of
	 *   the Gmail API.
	 * @throws {ReferenceReadError} When the link's access token cannot be had.
	 */
	async draftReply(
		user: ChatUser,
		input: { messageId: string; body: string },
		options: { agentReply?: boolean } = {},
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
		if (!GMAIL_ID.test(input.messageId)) {
			throw new GmailDraftsError(
				"messageNotFound",
				`not a Gmail message id: ${JSON.stringify(input.messageId)}`,
			);
		}
		const token = await gmailToken(this.#links, user);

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
		const original = await callGmailApi<MessageResponse>(
			this.#fetch,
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
		if (options.agentReply === true) {
			headers.agentReplyTo = input.messageId;
		}

		const draft = await callGmailApi<DraftResponse>(
			this.#fetch,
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
	return new GoogleGmailDrafts({
		links: gmailLinksFor(env, deps),
		fetch: deps.fetch,
	});
}

/**
 * Returns the users' links in D1 (`D1GoogleCredentials`) as {@link GmailLinks}, built on the first call, so that a
 * Worker without the Google secrets, or with a malformed `GOOGLE_TOKEN_KEY`, refuses only Gmail, with a
 * `ReferenceReadError` whose reason is in the language of `deps.locale()`.
 *
 * @param deps As for `googleCredentialsFor`.
 */
export function gmailLinksFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): GmailLinks {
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
	return {
		async find(user) {
			return (await built()).find(user);
		},
		async accessToken(user) {
			return (await built()).accessToken(user);
		},
	};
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
	const body = cutText(text.trim(), MAX_BODY_LENGTH);
	return {
		id,
		threadId: message.threadId ?? "",
		subject: header("Subject"),
		from: header("From"),
		receivedAt,
		body: body.text,
		bodyTruncated: body.truncated,
	};
}
