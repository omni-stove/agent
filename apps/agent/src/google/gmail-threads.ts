import { systemFolderOf } from "../mail-replies/criteria";
import {
	AGENT_REPLY_HEADER,
	MAX_MESSAGE_BODY_LENGTH,
	messageBodyText,
} from "../mail-replies/text";
import type {
	FoundMailMessages,
	Mailbox,
	MailCriteria,
	MailSearch,
	MailSearchResult,
	MailThread,
	SavedMailDraft,
} from "../mail-replies/types";
import type { ChatUser, Env } from "../types";
import type { GoogleCredentialsDeps } from "./credentials";
import { GMAIL_MESSAGES_URL, grantsMailSearch } from "./gmail";
import {
	attachmentNames,
	bodySource,
	callGmailApi,
	GMAIL_ID,
	GmailDraftsError,
	type GmailLinks,
	gmailToken,
	headerValue,
	type MessagePart,
} from "./gmail-api";
import {
	GMAIL_DRAFTS_URL,
	type GmailReplyDraft,
	GoogleGmailDrafts,
	gmailDraftUrl,
	gmailLinksFor,
} from "./gmail-drafts";

/** Gmail's `users.threads` collection of the linked account; `get` is `/{id}` under it. */
export const GMAIL_THREADS_URL =
	"https://gmail.googleapis.com/gmail/v1/users/me/threads";

/**
 * The most characters of all the bodies of a thread {@link GoogleMailReplies.readThread} returns together; past it,
 * messages between the first and the newest are left out.
 */
export const MAX_THREAD_LENGTH = 40000;

/** How many messages {@link GoogleMailReplies.newMessages} returns when no `limit` is given. */
export const DEFAULT_NEW_MESSAGES = 20;

/** The largest `limit` {@link GoogleMailReplies.newMessages} takes. */
export const MAX_NEW_MESSAGES = 100;

// Bounds the subrequests of one call, since a Worker's are counted; what is left is reported as `more`.
const MAX_LIST_PAGES = 10;

// Gmail is asked for this many messages at once, so that one call does not open a hundred connections.
const GET_BATCH = 10;

// A message with one of these is never new mail to answer, whatever the search says.
const NOT_RECEIVED_LABELS = new Set(["SENT", "DRAFT", "SPAM", "TRASH"]);

/** One message of a thread read by {@link GoogleMailReplies.readThread}. */
export interface GmailThreadMessage {
	/** Gmail's message id. */
	id: string;
	threadId: string;
	/** The headers as written, `""` when the message has none. */
	from: string;
	to: string;
	cc: string;
	subject: string;
	/** When Gmail received it (`internalDate`), in Unix epoch milliseconds. */
	receivedAt: number;
	/**
	 * The text of the body (its `text/plain` part, else its `text/html` part without the markup, else Gmail's
	 * excerpt), without what it quotes of the earlier messages, cut to {@link MAX_MESSAGE_BODY_LENGTH} characters.
	 */
	body: string;
	/** Whether {@link body} was cut. */
	bodyTruncated: boolean;
	/** Whether a quote of earlier mail was taken out of {@link body}. */
	quoteRemoved: boolean;
	/** The file names of its attachments, which are not read. */
	attachments: string[];
	/** Whether the linked account sent it (Gmail's `SENT` label, or `From` is the linked address). */
	fromSelf: boolean;
	/** Whether it is a draft, not sent. */
	draft: boolean;
	/** The URL that opens it in Gmail (a draft in the compose window), in the linked account. */
	url: string;
}

/** A thread read by {@link GoogleMailReplies.readThread}. */
export interface GmailThread {
	/** Gmail's thread id. */
	id: string;
	/**
	 * Its messages, oldest first, without those in the trash. When {@link omitted} is not 0, the first message is
	 * followed by the newest ones, and the omitted messages came between them.
	 */
	messages: GmailThreadMessage[];
	/** How many messages were left out after the first to keep the thread within {@link MAX_THREAD_LENGTH}. */
	omitted: number;
}

/** A message found by {@link GoogleMailReplies.newMessages}. */
export interface NewGmailMessage {
	id: string;
	threadId: string;
	/** When Gmail received it, in Unix epoch milliseconds. */
	receivedAt: number;
}

/** What {@link GoogleMailReplies.newMessages} found. */
export interface NewGmailMessages {
	/** The messages, oldest first. */
	messages: NewGmailMessage[];
	/**
	 * Whether the search stopped at the limit (or at the most pages read) while Gmail still listed messages, all
	 * of them received no later than the oldest of {@link messages}; some of them may turn out not to be new mail.
	 */
	more: boolean;
}

/** A draft saved by the agent ({@link GoogleMailReplies.saveReplyDraft}) found in a thread. */
export interface AgentReplyDraft {
	/** Gmail's draft id. */
	draftId: string;
	/** The id of the draft's message. */
	messageId: string;
	/** The id of the message the draft replies to. */
	replyTo: string;
	/** The URL that opens the draft in Gmail, in the linked account. */
	url: string;
}

/** A message of `users.threads.get` or `users.messages.get`, as far as it is read here. */
interface ThreadMessageResponse {
	id?: string;
	threadId?: string;
	labelIds?: string[];
	snippet?: string;
	internalDate?: string;
	payload?: MessagePart;
}

/** `users.threads.get`'s answer, as far as it is read here. */
interface ThreadResponse {
	id?: string;
	messages?: ThreadMessageResponse[];
}

/** `users.messages.list`'s answer, as far as it is read here. */
interface MessageListResponse {
	messages?: { id?: string }[];
	nextPageToken?: string;
}

/** `users.drafts.list`'s answer, as far as it is read here. */
interface DraftListResponse {
	drafts?: { id?: string; message?: { id?: string } }[];
	nextPageToken?: string;
}

/**
 * Reads the mailbox of the Google account a person linked for answering their mail: a whole thread, the new
 * messages matching a search, and the drafts the agent saved; and saves replies as drafts with
 * {@link GoogleGmailDrafts.draftReply}. Nothing is ever sent.
 *
 * Needs `gmail.readonly` on the link to read, and `gmail.compose` as well to save a draft (or a broader Gmail
 * scope), and the Gmail API enabled on the Google Cloud project.
 */
export class GoogleMailReplies {
	readonly #links: GmailLinks;
	readonly #fetch: typeof fetch;
	readonly #drafts: GoogleGmailDrafts;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Gmail API. */
	constructor(deps: { links: GmailLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#drafts = new GoogleGmailDrafts({
			links: deps.links,
			fetch: this.#fetch,
		});
	}

	/**
	 * Returns the thread `threadId` in `user`'s mailbox: all its messages but those in the trash, oldest first,
	 * drafts and the account's own included and marked. Each body leaves out what it quotes of the earlier
	 * messages, and attachments are named, not read. When the bodies are longer than {@link MAX_THREAD_LENGTH}
	 * together, the first message and as many of the newest as fit are kept and the count of those between is
	 * returned as `omitted`.
	 *
	 * @throws {GmailDraftsError} `notLinked`, `readScopeMissing`, `messageNotFound` when the thread is not in the
	 *   mailbox, its id is malformed, or all its messages are in the trash, or a failure of the Gmail API.
	 * @throws {ReferenceReadError} When the link's access token cannot be had.
	 */
	async readThread(user: ChatUser, threadId: string): Promise<GmailThread> {
		const { googleEmail, token } = await this.#reader(user);
		if (!GMAIL_ID.test(threadId)) {
			throw new GmailDraftsError(
				"messageNotFound",
				`not a Gmail thread id: ${JSON.stringify(threadId)}`,
			);
		}
		const url = new URL(`${GMAIL_THREADS_URL}/${encodeURIComponent(threadId)}`);
		url.searchParams.set("format", "full");
		const thread = await callGmailApi<ThreadResponse>(
			this.#fetch,
			url,
			token,
			"threads.get",
			{ method: "GET" },
			"readScopeMissing",
			true,
		);
		if (thread === null) {
			throw new GmailDraftsError(
				"messageNotFound",
				`Gmail has no thread ${threadId}`,
			);
		}
		const messages = (thread.messages ?? [])
			.filter((message) => !(message.labelIds ?? []).includes("TRASH"))
			.map((message) => ({ message, at: receivedAt(message) }))
			.sort((a, b) => a.at - b.at)
			.map(({ message, at }, index) =>
				threadMessage(message, at, threadId, googleEmail, index > 0),
			);
		if (messages.length === 0) {
			throw new GmailDraftsError(
				"messageNotFound",
				`Gmail thread ${threadId} has no message out of the trash`,
			);
		}
		const kept = withinLength(messages, MAX_THREAD_LENGTH);
		return {
			id: thread.id ?? threadId,
			messages: kept,
			omitted: messages.length - kept.length,
		};
	}

	/**
	 * Returns the messages matching the Gmail search `query` (as typed in Gmail's search box) that `user` received
	 * at or after `after` (Unix epoch ms), oldest first. Whatever `query` says (`OR`, `in:anywhere`, `in:sent`…),
	 * messages the account sent (labelled `SENT` or from its own address), drafts, spam and trash are left out, as
	 * each message's labels are checked after Gmail's search.
	 *
	 * Gmail lists the newest first, so when more than `limit` match, the newest `limit` are returned and `more` is
	 * true; the rest are older than all of them.
	 *
	 * @param input `limit` defaults to {@link DEFAULT_NEW_MESSAGES}, at most {@link MAX_NEW_MESSAGES}.
	 * @throws {RangeError} When `query` is blank, `after` is not a finite time, or `limit` is not a whole number
	 *   from 1 to {@link MAX_NEW_MESSAGES}.
	 * @throws {GmailDraftsError} `notLinked`, `readScopeMissing`, or a failure of the Gmail API.
	 * @throws {ReferenceReadError} When the link's access token cannot be had.
	 */
	async newMessages(
		user: ChatUser,
		input: { query: string; after: number; limit?: number },
	): Promise<NewGmailMessages> {
		const query = input.query.trim();
		if (query === "") {
			throw new RangeError("the Gmail search is empty");
		}
		if (!Number.isFinite(input.after)) {
			throw new RangeError(`not a time: ${input.after}`);
		}
		const limit = input.limit ?? DEFAULT_NEW_MESSAGES;
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_NEW_MESSAGES) {
			throw new RangeError(
				`the limit must be a whole number from 1 to ${MAX_NEW_MESSAGES}: ${limit}`,
			);
		}
		const { googleEmail, token } = await this.#reader(user);
		const q = newMailSearch(query, input.after);

		const found: NewGmailMessage[] = [];
		const seen = new Set<string>();
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
			const listUrl = new URL(GMAIL_MESSAGES_URL);
			listUrl.searchParams.set("q", q);
			listUrl.searchParams.set("maxResults", String(limit));
			if (pageToken !== undefined) {
				listUrl.searchParams.set("pageToken", pageToken);
			}
			const list = await callGmailApi<MessageListResponse>(
				this.#fetch,
				listUrl,
				token,
				"messages.list",
				{ method: "GET" },
				"readScopeMissing",
			);
			// A message that arrives while the pages are read shifts the pages, and Gmail lists it again.
			const ids = (list?.messages ?? [])
				.map((entry) => entry.id)
				.filter(
					(id): id is string =>
						typeof id === "string" && GMAIL_ID.test(id) && !seen.has(id),
				);
			for (const id of ids) {
				seen.add(id);
			}
			pageToken =
				typeof list?.nextPageToken === "string" && list.nextPageToken !== ""
					? list.nextPageToken
					: undefined;

			for (let start = 0; start < ids.length; start += GET_BATCH) {
				const batch = ids.slice(start, start + GET_BATCH);
				const read = await Promise.all(
					batch.map((id) => this.#received(token, id, googleEmail)),
				);
				for (const [index, message] of read.entries()) {
					if (message === null || message.receivedAt < input.after) {
						continue;
					}
					found.push(message);
					if (found.length === limit) {
						return {
							messages: oldestFirst(found),
							more: start + index + 1 < ids.length || pageToken !== undefined,
						};
					}
				}
			}
			if (pageToken === undefined) {
				return { messages: oldestFirst(found), more: false };
			}
		}
		return { messages: oldestFirst(found), more: true };
	}

	/**
	 * Saves `body` as a draft replying to the message `messageId` in its thread, as
	 * {@link GoogleGmailDrafts.draftReply} does, marked so that {@link findReplyDraft} finds it. Not idempotent:
	 * after a failure, call {@link findReplyDraft} before calling it again.
	 *
	 * @throws As {@link GoogleGmailDrafts.draftReply}.
	 */
	async saveReplyDraft(
		user: ChatUser,
		input: { messageId: string; body: string },
	): Promise<GmailReplyDraft> {
		return this.#drafts.draftReply(user, input, { agentReply: true });
	}

	/**
	 * Returns the newest draft in the thread `threadId` that {@link saveReplyDraft} saved and its person has not
	 * sent or deleted, so that a save that failed after Gmail had kept the draft is not made twice.
	 *
	 * A draft its person edited in Gmail may have lost its mark, and is then not found.
	 *
	 * @returns `null` when there is none, or the thread is not in the mailbox.
	 * @throws {GmailDraftsError} `notLinked`, `readScopeMissing`, or a failure of the Gmail API.
	 * @throws {ReferenceReadError} When the link's access token cannot be had.
	 */
	async findReplyDraft(
		user: ChatUser,
		threadId: string,
	): Promise<AgentReplyDraft | null> {
		const { googleEmail, token } = await this.#reader(user);
		if (!GMAIL_ID.test(threadId)) {
			return null;
		}
		const threadUrl = new URL(
			`${GMAIL_THREADS_URL}/${encodeURIComponent(threadId)}`,
		);
		threadUrl.searchParams.set("format", "metadata");
		threadUrl.searchParams.set("metadataHeaders", AGENT_REPLY_HEADER);
		const thread = await callGmailApi<ThreadResponse>(
			this.#fetch,
			threadUrl,
			token,
			"threads.get",
			{ method: "GET" },
			"readScopeMissing",
			true,
		);
		const marked = new Map<string, { replyTo: string; receivedAt: number }>();
		for (const message of thread?.messages ?? []) {
			const replyTo = headerValue(
				message.payload?.headers ?? [],
				AGENT_REPLY_HEADER,
			).trim();
			if (
				typeof message.id === "string" &&
				(message.labelIds ?? []).includes("DRAFT") &&
				GMAIL_ID.test(replyTo)
			) {
				marked.set(message.id, {
					replyTo,
					receivedAt: Number(message.internalDate) || 0,
				});
			}
		}
		if (marked.size === 0) {
			return null;
		}

		// threads.get names a draft's message, not the draft; only drafts.list tells which draft holds it.
		let best: AgentReplyDraft | null = null;
		let bestAt = Number.NEGATIVE_INFINITY;
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
			const listUrl = new URL(GMAIL_DRAFTS_URL);
			listUrl.searchParams.set("maxResults", "500");
			if (pageToken !== undefined) {
				listUrl.searchParams.set("pageToken", pageToken);
			}
			const list = await callGmailApi<DraftListResponse>(
				this.#fetch,
				listUrl,
				token,
				"drafts.list",
				{ method: "GET" },
				"readScopeMissing",
			);
			for (const draft of list?.drafts ?? []) {
				const messageId = draft.message?.id;
				const mark =
					typeof messageId === "string" ? marked.get(messageId) : undefined;
				if (
					mark === undefined ||
					typeof messageId !== "string" ||
					typeof draft.id !== "string" ||
					draft.id === "" ||
					mark.receivedAt <= bestAt
				) {
					continue;
				}
				best = {
					draftId: draft.id,
					messageId,
					replyTo: mark.replyTo,
					url: gmailDraftUrl(googleEmail, messageId),
				};
				bestAt = mark.receivedAt;
			}
			pageToken =
				typeof list?.nextPageToken === "string" && list.nextPageToken !== ""
					? list.nextPageToken
					: undefined;
			if (pageToken === undefined) {
				break;
			}
		}
		return best;
	}

	/** Checks that `user` has a link that reads mail, and returns its address and a fresh access token. */
	async #reader(
		user: ChatUser,
	): Promise<{ googleEmail: string; token: string }> {
		const link = await this.#links.find(user);
		if (link === null) {
			throw new GmailDraftsError("notLinked", "no Google link");
		}
		// gmail.metadata is not enough: it reads neither a body nor a search.
		if (!grantsMailSearch(link.scopes)) {
			throw new GmailDraftsError(
				"readScopeMissing",
				"the Google link cannot read mail",
			);
		}
		return {
			googleEmail: link.googleEmail,
			token: await gmailToken(this.#links, user),
		};
	}

	/** Reads the labels and sender of the message `id`, and returns it unless it is not mail received. */
	async #received(
		token: string,
		id: string,
		googleEmail: string,
	): Promise<NewGmailMessage | null> {
		const url = new URL(`${GMAIL_MESSAGES_URL}/${encodeURIComponent(id)}`);
		url.searchParams.set("format", "metadata");
		url.searchParams.set("metadataHeaders", "From");
		const message = await callGmailApi<ThreadMessageResponse>(
			this.#fetch,
			url,
			token,
			"messages.get",
			{ method: "GET" },
			"readScopeMissing",
			true,
		);
		// Deleted between the list and the read.
		if (message === null) {
			return null;
		}
		if (
			(message.labelIds ?? []).some((label) => NOT_RECEIVED_LABELS.has(label))
		) {
			return null;
		}
		if (
			isOwnAddress(
				headerValue(message.payload?.headers ?? [], "From"),
				googleEmail,
			)
		) {
			return null;
		}
		const threadId = message.threadId;
		if (typeof threadId !== "string" || threadId === "") {
			throw new GmailDraftsError(
				"failed",
				"Gmail API messages.get answered without the thread's id",
			);
		}
		return { id, threadId, receivedAt: receivedAt(message) };
	}
}

/**
 * The Gmail of the Google account each person linked, as the {@link Mailbox} the replies read and write:
 * {@link GoogleMailReplies} reads threads, lists new mail and saves drafts, and {@link GoogleGmailDrafts} searches and
 * finds the thread a message is in. Every failure of Gmail is a {@link GmailDraftsError}, which is a `MailboxError`.
 *
 * - `readThread` leaves the thread's drafts out, as the model is to answer the mail, not the drafts.
 * - `newMessages` and `find` search with {@link gmailSearchOf} of the criteria.
 * - `findReplyDraft` finds the thread of the message and returns the agent's newest draft in it only when it replies
 *   to that message.
 * - `messageUrl` opens the message in the account `user` linked; Gmail always has one.
 */
export class GmailMailbox implements Mailbox {
	readonly #links: GmailLinks;
	readonly #replies: GoogleMailReplies;
	readonly #drafts: GoogleGmailDrafts;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Gmail API. */
	constructor(deps: { links: GmailLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#replies = new GoogleMailReplies(deps);
		this.#drafts = new GoogleGmailDrafts(deps);
	}

	async readThread(user: ChatUser, threadId: string): Promise<MailThread> {
		const thread = await this.#replies.readThread(user, threadId);
		return {
			id: thread.id,
			messages: thread.messages
				.filter((message) => !message.draft)
				.map((message) => ({
					id: message.id,
					from: message.from,
					to: message.to,
					cc: message.cc,
					subject: message.subject,
					receivedAt: message.receivedAt,
					fromMe: message.fromSelf,
					body: message.body,
					bodyTruncated: message.bodyTruncated,
				})),
		};
	}

	/** @throws {RangeError} Also when `criteria` are empty, as Gmail would list the whole mailbox. */
	async newMessages(
		user: ChatUser,
		input: { criteria: MailCriteria; after: number },
	): Promise<FoundMailMessages> {
		const found = await this.#replies.newMessages(user, {
			query: gmailSearchOf(input.criteria),
			after: input.after,
		});
		return { messages: found.messages, more: found.more };
	}

	async find(user: ChatUser, input: MailSearch): Promise<MailSearchResult[]> {
		if (
			input.days !== null &&
			(!Number.isInteger(input.days) || input.days < 1)
		) {
			throw new RangeError(
				`the days must be a positive whole number: ${input.days}`,
			);
		}
		const query = [
			gmailSearchOf(input.criteria),
			input.words.trim(),
			input.days === null ? "" : `newer_than:${input.days}d`,
		]
			.filter((part) => part !== "")
			.join(" ");
		if (query === "") {
			throw new RangeError("the search matches the whole mailbox");
		}
		return this.#drafts.search(user, query);
	}

	async saveReplyDraft(
		user: ChatUser,
		input: { messageId: string; body: string },
	): Promise<SavedMailDraft> {
		const draft = await this.#replies.saveReplyDraft(user, input);
		return { id: draft.draftId, url: draft.url };
	}

	async findReplyDraft(
		user: ChatUser,
		{ messageId }: { messageId: string },
	): Promise<SavedMailDraft | null> {
		const threadId = await this.#drafts.threadToAnswer(user, messageId);
		const draft = await this.#replies.findReplyDraft(user, threadId);
		return draft !== null && draft.replyTo === messageId
			? { id: draft.draftId, url: draft.url }
			: null;
	}

	async messageUrl(user: ChatUser, messageId: string): Promise<string> {
		const link = await this.#links.find(user);
		if (link === null) {
			throw new GmailDraftsError("notLinked", "no Google link");
		}
		return gmailMessageUrl(link.googleEmail, messageId);
	}
}

/**
 * Returns the {@link GoogleMailReplies} over the users' links in D1 (`D1GoogleCredentials`), as
 * `googleGmailDraftsFor` builds its links.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Gmail API.
 */
export function googleMailRepliesFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): GoogleMailReplies {
	return new GoogleMailReplies({
		links: gmailLinksFor(env, deps),
		fetch: deps.fetch,
	});
}

/**
 * Returns the {@link GmailMailbox} over the users' links in D1 (`gmailLinksFor`), built on the first call so that a
 * Worker without the Google secrets refuses only Gmail.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Gmail API.
 */
export function gmailMailboxFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): GmailMailbox {
	return new GmailMailbox({
		links: gmailLinksFor(env, deps),
		fetch: deps.fetch,
	});
}

/**
 * Returns the URL that opens the message `messageId` (in its thread) in Gmail, signed in as `googleEmail` so that a
 * browser signed in to several Google accounts opens the linked one.
 */
export function gmailMessageUrl(
	googleEmail: string,
	messageId: string,
): string {
	const url = new URL("https://mail.google.com/mail/");
	url.searchParams.set("authuser", googleEmail);
	url.hash = `all/${encodeURIComponent(messageId)}`;
	return url.href;
}

/**
 * Returns the Gmail search of `criteria`: `from:(…)` and `to:(…)` with their addresses or domains joined by `OR`,
 * `subject:"…"`, and the folder as `label:…` (a system folder, by any provider's name of it, as Gmail's own `in:` or
 * `is:`); `""` for empty criteria. Double quotes in the subject, which Gmail cannot escape, become spaces.
 *
 * @example
 *   gmailSearchOf({ from: ["a@example.com", "example.jp"], subject: "見積" });
 *   // 'from:(a@example.com OR example.jp) subject:"見積"'
 */
export function gmailSearchOf(criteria: MailCriteria): string {
	const parts: string[] = [];
	const addresses = (operator: string, list: string[] | undefined) => {
		const values = (list ?? []).filter((value) => value !== "");
		if (values.length > 0) {
			parts.push(`${operator}:(${values.join(" OR ")})`);
		}
	};
	addresses("from", criteria.from);
	addresses("to", criteria.to);
	const subject = (criteria.subject ?? "").replaceAll('"', " ").trim();
	if (subject !== "") {
		parts.push(`subject:"${subject}"`);
	}
	const folder = (criteria.folder ?? "").trim();
	if (folder !== "") {
		parts.push(gmailFolderTerm(folder));
	}
	return parts.join(" ");
}

/**
 * Returns the Gmail search for the new mail matching `query` received at or after `after` (Unix epoch ms): `query`
 * in parentheses, so that an `OR` in it does not reach the terms after it, and terms that leave out the account's
 * own mail, drafts, spam and trash. Gmail's reading of an odd `query` cannot be relied on, so
 * {@link GoogleMailReplies.newMessages} checks each message's labels as well.
 */
export function newMailSearch(query: string, after: number): string {
	return [
		`(${query})`,
		// Gmail reads a bare number after `after:` as epoch seconds, which avoids its date's time zone.
		`after:${Math.floor(after / 1000)}`,
		"-in:sent",
		"-in:drafts",
		"-in:spam",
		"-in:trash",
		"-in:chats",
	].join(" ");
}

function gmailFolderTerm(folder: string): string {
	switch (systemFolderOf(folder)) {
		case "inbox":
			return "in:inbox";
		case "sent":
			return "in:sent";
		case "drafts":
			return "in:drafts";
		case "spam":
			return "in:spam";
		case "trash":
			return "in:trash";
		case "archive":
			return "in:anywhere";
		case "flagged":
			return "is:starred";
		case "important":
			return "is:important";
		default:
			// Gmail's search names a label with its spaces and slashes (nesting) as hyphens, in lowercase.
			return `label:"${folder
				.replaceAll('"', " ")
				.trim()
				.replace(/[\s/]+/g, "-")
				.toLowerCase()}"`;
	}
}

function threadMessage(
	message: ThreadMessageResponse,
	at: number,
	threadId: string,
	googleEmail: string,
	afterOthers: boolean,
): GmailThreadMessage {
	const id = message.id;
	if (typeof id !== "string" || !GMAIL_ID.test(id)) {
		throw new GmailDraftsError(
			"failed",
			"Gmail API threads.get answered a message without its id",
		);
	}
	const headers = message.payload?.headers ?? [];
	const labels = message.labelIds ?? [];
	const from = headerValue(headers, "From");
	const draft = labels.includes("DRAFT");
	const body = messageBodyText(
		bodySource(message.payload),
		message.snippet ?? "",
		afterOthers,
	);
	return {
		id,
		threadId: message.threadId ?? threadId,
		from,
		to: headerValue(headers, "To"),
		cc: headerValue(headers, "Cc"),
		subject: headerValue(headers, "Subject"),
		receivedAt: at,
		body: body.body,
		bodyTruncated: body.truncated,
		quoteRemoved: body.quoteRemoved,
		attachments: attachmentNames(message.payload),
		fromSelf: labels.includes("SENT") || isOwnAddress(from, googleEmail),
		draft,
		url: draft
			? gmailDraftUrl(googleEmail, id)
			: gmailMessageUrl(googleEmail, id),
	};
}

/**
 * Returns the first of `messages` and as many of the newest as fit, with the first, in `max` characters of
 * bodies; the newest is kept even when it does not fit.
 */
function withinLength(
	messages: GmailThreadMessage[],
	max: number,
): GmailThreadMessage[] {
	const length = (message: GmailThreadMessage) => [...message.body].length;
	const total = messages.reduce((sum, message) => sum + length(message), 0);
	if (total <= max || messages.length <= 2) {
		return messages;
	}
	const newest: GmailThreadMessage[] = [];
	let used = length(messages[0]);
	for (let index = messages.length - 1; index > 0; index -= 1) {
		const size = length(messages[index]);
		if (newest.length > 0 && used + size > max) {
			break;
		}
		newest.unshift(messages[index]);
		used += size;
	}
	return [messages[0], ...newest];
}

function receivedAt(message: ThreadMessageResponse): number {
	const at = Number(message.internalDate);
	if (message.internalDate === undefined || !Number.isFinite(at)) {
		throw new GmailDraftsError(
			"failed",
			`Gmail API answered an unreadable internalDate: ${message.internalDate}`,
		);
	}
	return at;
}

function oldestFirst(messages: NewGmailMessage[]): NewGmailMessage[] {
	return [...messages].sort((a, b) => a.receivedAt - b.receivedAt);
}

/** Whether one of the addresses in the header value `from` is `googleEmail`. */
function isOwnAddress(from: string, googleEmail: string): boolean {
	if (googleEmail === "") {
		return false;
	}
	const own = googleEmail.toLowerCase();
	return (from.match(/[^\s<>,;:"()]+@[^\s<>,;:"()]+/g) ?? []).some(
		(address) => address.toLowerCase() === own,
	);
}
