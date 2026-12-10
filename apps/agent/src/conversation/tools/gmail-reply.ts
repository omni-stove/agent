import {
	GmailDraftsError,
	type GoogleGmailDrafts,
} from "../../google/gmail-drafts";
import { gmailDraftsWords } from "../../google/gmail-drafts-messages";
import type { Locale } from "../../i18n/locale";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { jstMinute } from "./search-messages";

/** The longest Gmail search `find_gmail_messages` takes. */
export const MAX_QUERY_LENGTH = 500;

/** The longest reply `draft_gmail_reply` saves, in characters. */
export const MAX_REPLY_LENGTH = 10000;

/** The input of `find_gmail_messages`, as the model sends it. */
export interface FindGmailMessagesInput {
	query: string;
}

/** One message found, as the model sees it. */
export interface ShownGmailMessage {
	/** For `draft_gmail_reply`. */
	id: string;
	subject: string;
	from: string;
	/** When Gmail received it, in JST (`YYYY-MM-DD HH:mm`). */
	date: string;
	/** The text of the body, for the model to write a reply from; never posted to the thread. */
	body: string;
	body_truncated: boolean;
}

/** What `find_gmail_messages` returns to the model. */
export interface FindGmailMessagesOutput {
	/** The lines to post to the thread: the subjects alone. */
	reply: string;
	/** Newest first. */
	messages: ShownGmailMessage[];
}

/** The input of `draft_gmail_reply`, as the model sends it. */
export interface DraftGmailReplyInput {
	message_id: string;
	body: string;
}

/** What `draft_gmail_reply` returns to the model. */
export interface DraftGmailReplyOutput {
	/** The lines to post to the thread: the draft's subject and its link. */
	reply: string;
	subject: string;
	url: string;
}

/**
 * Builds the conversation tool `find_gmail_messages`, with which a user has the agent search the Gmail of the
 * Google account they linked, to pick a message to answer with `draft_gmail_reply`. The model is given each
 * message's sender and body to write the reply from; the thread is given only the subjects, as it may be in a
 * public channel.
 *
 * @param deps `gmail` searches the requester's mailbox (see `googleGmailDraftsFor`).
 */
export function findGmailMessagesTool(deps: {
	gmail: Pick<GoogleGmailDrafts, "search">;
}): ConversationTool<FindGmailMessagesInput, FindGmailMessagesOutput> {
	return {
		name: "find_gmail_messages",
		description: [
			"Search the user's Gmail with a Gmail search query and read up to 10 matching emails, newest first,",
			"to answer one with draft_gmail_reply.",
			"The thread may be public: post only `reply` (the subjects) there, and never quote a sender or a body.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description:
						'As typed in Gmail\'s search box, e.g. `from:tanaka@example.com subject:見積 newer_than:7d` or `"invoice 2026-12"`.',
				},
			},
			required: ["query"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = gmailDraftsWords(context.locale);
			const query = typeof input.query === "string" ? input.query.trim() : "";
			if (query === "") {
				throw new ToolError(words.emptyQuery);
			}
			if (query.length > MAX_QUERY_LENGTH) {
				throw new ToolError(words.queryTooLong(MAX_QUERY_LENGTH));
			}
			const found = await relay(
				() => deps.gmail.search(context.user, query),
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
		},
	};
}

/**
 * Builds the conversation tool `draft_gmail_reply`, with which a user has the agent save a reply to a message
 * found by `find_gmail_messages` as a draft in its Gmail thread. Nothing is sent: the user opens the draft from
 * the link, checks it and sends it. Only the subject and the link are returned, so the reply's text does not
 * reach the thread through the tool.
 *
 * @param deps `gmail` saves the draft in the requester's mailbox (see `googleGmailDraftsFor`).
 */
export function draftGmailReplyTool(deps: {
	gmail: Pick<GoogleGmailDrafts, "draftReply">;
}): ConversationTool<DraftGmailReplyInput, DraftGmailReplyOutput> {
	return {
		name: "draft_gmail_reply",
		description: [
			"Save a reply to an email found by find_gmail_messages as a Gmail draft in its thread, addressed to its sender. It is not sent.",
			"Post only `reply` (the subject and the draft's link) to the thread, not the reply's text.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				message_id: {
					type: "string",
					description: "The `id` of the email from find_gmail_messages.",
				},
				body: {
					type: "string",
					description:
						"The reply's plain text, with greeting and sign-off, without quoting the original.",
				},
			},
			required: ["message_id", "body"],
			additionalProperties: false,
		},
		async run(input, context) {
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
				() => deps.gmail.draftReply(context.user, { messageId, body }),
				context.locale,
			);
			return {
				reply: words.drafted(draft.subject, draft.url),
				subject: draft.subject,
				url: draft.url,
			};
		},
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
