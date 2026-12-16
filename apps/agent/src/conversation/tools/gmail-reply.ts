import {
	GmailDraftsError,
	type GoogleGmailDrafts,
} from "../../google/gmail-drafts";
import { gmailDraftsWords } from "../../google/gmail-drafts-messages";
import type { Locale } from "../../i18n/locale";
import type { ChatUser, ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { jstMinute } from "./search-messages";

/** The longest Gmail search `gmail` `find` takes. */
export const MAX_QUERY_LENGTH = 500;

/** The longest reply `gmail` `draft_reply` saves, in characters. */
export const MAX_REPLY_LENGTH = 10000;

/** What `gmail` does: search the mailbox, or save a reply to a found email as a draft. */
export type GmailOperation = "find" | "draft_reply";

const OPERATIONS: readonly GmailOperation[] = ["find", "draft_reply"];

/**
 * The input of `gmail`, as the model sends it. Which fields are read depends on `operation`: `find` reads
 * `query`; `draft_reply` reads `message_id` and `body`.
 */
export interface GmailInput {
	operation: GmailOperation;
	/** For `find`. */
	query?: string;
	/** For `draft_reply`: the `id` of an email `find` returned. */
	message_id?: string;
	/** For `draft_reply`. */
	body?: string;
}

/** One message found, as the model sees it. */
export interface ShownGmailMessage {
	/** For `draft_reply`. */
	id: string;
	subject: string;
	from: string;
	/** When Gmail received it, in JST (`YYYY-MM-DD HH:mm`). */
	date: string;
	/** The text of the body, for the model to write a reply from; never posted to the thread. */
	body: string;
	body_truncated: boolean;
}

/** What `gmail` returns to the model on `find`. */
export interface FindGmailMessagesOutput {
	/** The lines to post to the thread: the subjects alone. */
	reply: string;
	/** Newest first. */
	messages: ShownGmailMessage[];
}

/** What `gmail` returns to the model on `draft_reply`. */
export interface DraftGmailReplyOutput {
	/** The lines to post to the thread: the draft's subject and its link. */
	reply: string;
	subject: string;
	url: string;
}

/** What `gmail` returns to the model, by operation. */
export type GmailOutput = FindGmailMessagesOutput | DraftGmailReplyOutput;

/**
 * Builds the conversation tool `gmail`, with which a user has the agent search the Gmail of the Google account
 * they linked (`operation` `find`) and save a reply to a found message as a draft in its Gmail thread
 * (`draft_reply`). `find` gives the model each message's sender and body to write the reply from, and the thread
 * only the subjects, as it may be in a public channel. Nothing is sent: the user opens the draft from the link,
 * checks it and sends it, and only its subject and link are returned, so the reply's text does not reach the
 * thread through the tool. `find` reads at most {@link MAX_FOUND_MESSAGES} messages, newest first. It has no
 * `readOnly`, as `find` also returns a `reply` to post.
 *
 * @param deps `gmail` searches and saves drafts in the requester's mailbox (see `googleGmailDraftsFor`).
 * @throws {ToolError} From `run`, when the operation is not one of the two, its input is missing, the search is
 *   longer than {@link MAX_QUERY_LENGTH} or the reply than {@link MAX_REPLY_LENGTH} characters, or Gmail refuses or
 *   fails (final, except for a message that is not found).
 * @feature gmail
 */
export function gmailTool(deps: {
	gmail: Pick<GoogleGmailDrafts, "search" | "draftReply">;
}): ConversationTool<GmailInput, GmailOutput> {
	return {
		name: "gmail",
		description: [
			"Search the user's Gmail and save replies as drafts. Nothing is sent.",
			"find takes a Gmail search query and reads up to 10 matching emails, newest first.",
			"draft_reply saves a reply to one email as a Gmail draft in its thread, addressed to its sender; its `message_id` is the `id` that find returned.",
			"The thread may be public: post only `reply` there (the subjects, or the draft's subject and link), and never quote a sender, a body or the reply's text.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"find: search the emails; draft_reply: save a reply to one as a draft.",
				},
				query: {
					type: "string",
					description:
						'For find: as typed in Gmail\'s search box, e.g. `from:tanaka@example.com subject:見積 newer_than:7d` or `"invoice 2026-12"`.',
				},
				message_id: {
					type: "string",
					description:
						"For draft_reply: the `id` of the email that find returned.",
				},
				body: {
					type: "string",
					description:
						"For draft_reply: the reply's plain text, with greeting and sign-off, without quoting the original.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const operation = OPERATIONS.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					gmailDraftsWords(context.locale).operationInvalid(
						String(JSON.stringify(input.operation)),
					),
				);
			}
			switch (operation) {
				case "find":
					return findMessages(deps.gmail, input, context);
				case "draft_reply":
					return draftReply(deps.gmail, input, context);
			}
		},
	};
}

async function findMessages(
	gmail: Pick<GoogleGmailDrafts, "search">,
	input: GmailInput,
	context: { user: ChatUser; locale: Locale },
): Promise<FindGmailMessagesOutput> {
	const words = gmailDraftsWords(context.locale);
	const query = typeof input.query === "string" ? input.query.trim() : "";
	if (query === "") {
		throw new ToolError(words.emptyQuery);
	}
	if (query.length > MAX_QUERY_LENGTH) {
		throw new ToolError(words.queryTooLong(MAX_QUERY_LENGTH));
	}
	const found = await relay(
		() => gmail.search(context.user, query),
		context.locale,
	);
	return {
		reply:
			found.length === 0
				? words.nothingFound
				: words.found(found.map((message) => message.subject)),
		messages: found.map((message) => ({
			id: message.id,
			subject: message.subject,
			from: message.from,
			date: jstMinute(new Date(message.receivedAt).toISOString()),
			body: message.body,
			body_truncated: message.bodyTruncated,
		})),
	};
}

async function draftReply(
	gmail: Pick<GoogleGmailDrafts, "draftReply">,
	input: GmailInput,
	context: { user: ChatUser; locale: Locale },
): Promise<DraftGmailReplyOutput> {
	const words = gmailDraftsWords(context.locale);
	const messageId =
		typeof input.message_id === "string" ? input.message_id.trim() : "";
	if (messageId === "") {
		throw new ToolError(words.failure.messageNotFound);
	}
	const body = typeof input.body === "string" ? input.body : "";
	if (body.trim() === "") {
		throw new ToolError(words.emptyBody);
	}
	if (body.length > MAX_REPLY_LENGTH) {
		throw new ToolError(words.bodyTooLong(MAX_REPLY_LENGTH));
	}
	const draft = await relay(
		() => gmail.draftReply(context.user, { messageId, body }),
		context.locale,
	);
	return {
		reply: words.drafted(draft.subject, draft.url),
		subject: draft.subject,
		url: draft.url,
	};
}

/** Runs `call`, turning a {@link GmailDraftsError} into a {@link ToolError} with the reason for the thread. */
async function relay<T>(call: () => Promise<T>, locale: Locale): Promise<T> {
	try {
		return await call();
	} catch (error) {
		if (!(error instanceof GmailDraftsError)) {
			throw error;
		}
		if (error.kind === "failed" || error.kind === "unreachable") {
			console.error("Gmail could not be used", error);
		}
		// A message ID that is wrong or unknown is fixed by the model searching again and passing the right one.
		throw new ToolError(gmailDraftsWords(locale).failure[error.kind], {
			final: error.kind !== "messageNotFound",
		});
	}
}
