import type { ChatChannel } from "../../channels/resolver";
import {
	GmailDraftsError,
	type GoogleGmailDrafts,
} from "../../google/gmail-drafts";
import { gmailDraftsWords } from "../../google/gmail-drafts-messages";
import type { Locale } from "../../i18n/locale";
import type { MailReplyStore } from "../../mail-replies/store";
import type { MailReplyStarter } from "../../mail-replies/types";
import type {
	ChatUser,
	ConversationTool,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { jstMinute } from "./search-messages";

/** The longest Gmail search `gmail` `find` takes. */
export const MAX_QUERY_LENGTH = 500;

/** The longest reply `gmail` `draft_reply` saves, in characters. */
export const MAX_REPLY_LENGTH = 10000;

/**
 * What `gmail` does: search the mailbox, save a reply to a found email as a draft, or have the agent work out the
 * reply to a found email itself.
 */
export type GmailOperation = "find" | "draft_reply" | "answer";

const OPERATIONS: readonly GmailOperation[] = ["find", "draft_reply"];

const OPERATIONS_WITH_ANSWER: readonly GmailOperation[] = [
	...OPERATIONS,
	"answer",
];

/**
 * The input of `gmail`, as the model sends it. Which fields are read depends on `operation`: `find` reads
 * `query`; `draft_reply` reads `message_id` and `body`; `answer` reads `message_id`.
 */
export interface GmailInput {
	operation: GmailOperation;
	/** For `find`. */
	query?: string;
	/** For `draft_reply` and `answer`: the `id` of an email `find` returned. */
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

/** What `gmail` returns to the model on `answer`. */
export interface AnswerGmailMessageOutput {
	/** The line to post to the thread: that the reply is being worked out, or already was. */
	reply: string;
	/** `started` when it was begun now, `in_progress` when it already was. */
	status: "started" | "in_progress";
}

/** What `gmail` returns to the model, by operation. */
export type GmailOutput =
	| FindGmailMessagesOutput
	| DraftGmailReplyOutput
	| AnswerGmailMessageOutput;

/**
 * What `gmail` `answer` needs: where the reply's progress is posted, the repo looked into, and what begins it. Given
 * only in a channel bound to a repo.
 */
export interface GmailAnswerDeps {
	/** Takes the email and begins answering it. */
	starter: MailReplyStarter;
	/** Tells whether the email is already being answered. */
	jobs: Pick<MailReplyStore, "openJobFor">;
	users: UserRegistry;
	/** Reads the email's Gmail thread, and checks that the link can read mail and save drafts. */
	gmail: Pick<GoogleGmailDrafts, "threadToAnswer">;
	/** The repo the channel is bound to, whose code the questions are asked of. */
	repo: RepoName;
	/** The thread's channel, where the progress is posted. */
	channel: ChatChannel;
}

/**
 * Builds the conversation tool `gmail`, with which a user has the agent search the Gmail of the Google account
 * they linked (`operation` `find`) and save a reply to a found message as a draft in its Gmail thread
 * (`draft_reply`). `find` gives the model each message's sender and body to write the reply from, and the thread
 * only the subjects, as it may be in a public channel. Nothing is sent: the user opens the draft from the link,
 * checks it and sends it, and only its subject and link are returned, so the reply's text does not reach the
 * thread through the tool. `find` reads at most {@link MAX_FOUND_MESSAGES} messages, newest first. It has no
 * `readOnly`, as `find` also returns a `reply` to post.
 *
 * In a channel bound to a repo, `answer` has the agent work out the reply to a found message itself: it decides
 * whether a reply is needed, looks into the repo's code when the email asks about the product, and saves the reply
 * as a Gmail draft, posting its progress in the channel. It needs a GitHub link, and a Google link that can read
 * mail and save drafts. Asked again while the same email is under way, it says so instead of beginning again.
 *
 * @param deps `gmail` searches and saves drafts in the requester's mailbox (see `googleGmailDraftsFor`); without
 *   `answer`, the tool has no `answer` operation and its schema stays as it was before `answer` existed.
 * @throws {ToolError} From `run`, when the operation is not one it has, its input is missing, the search is
 *   longer than {@link MAX_QUERY_LENGTH} or the reply than {@link MAX_REPLY_LENGTH} characters, the caller of
 *   `answer` has no GitHub link (final), or Gmail refuses or fails (final, except for a message that is not found).
 * @feature gmail
 */
export function gmailTool(deps: {
	gmail: Pick<GoogleGmailDrafts, "search" | "draftReply">;
	answer?: GmailAnswerDeps;
}): ConversationTool<GmailInput, GmailOutput> {
	const answer = deps.answer;
	const operations = answer === undefined ? OPERATIONS : OPERATIONS_WITH_ANSWER;
	return {
		name: "gmail",
		description: [
			"Search the user's Gmail and save replies as drafts. Nothing is sent.",
			"find takes a Gmail search query and reads up to 10 matching emails, newest first.",
			"draft_reply saves a reply to one email as a Gmail draft in its thread, addressed to its sender; its `message_id` is the `id` that find returned.",
			...(answer === undefined
				? []
				: [
						"answer has the agent work out the reply to one email itself, looking into this channel's repository when the email asks about the product, and save it as a draft; use it when the user asks you to answer or reply to an email rather than giving the reply's text. Its `message_id` is the `id` that find returned.",
					]),
			"The thread may be public: post only `reply` there (the subjects, or the draft's subject and link), and never quote a sender, a body or the reply's text.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...operations],
					description:
						answer === undefined
							? "find: search the emails; draft_reply: save a reply to one as a draft."
							: "find: search the emails; draft_reply: save a reply you wrote to one as a draft; answer: have the agent work out and draft the reply to one.",
				},
				query: {
					type: "string",
					description:
						'For find: as typed in Gmail\'s search box, e.g. `from:tanaka@example.com subject:見積 newer_than:7d` or `"invoice 2026-12"`.',
				},
				message_id: {
					type: "string",
					description:
						answer === undefined
							? "For draft_reply: the `id` of the email that find returned."
							: "For draft_reply and answer: the `id` of the email that find returned.",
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
			const operation = operations.find((value) => value === input.operation);
			if (operation === undefined) {
				const words = gmailDraftsWords(context.locale);
				const value = String(JSON.stringify(input.operation));
				throw new ToolError(
					answer === undefined
						? words.operationInvalid(value)
						: words.operationInvalidWithAnswer(value),
				);
			}
			switch (operation) {
				case "find":
					return findMessages(deps.gmail, input, context);
				case "draft_reply":
					return draftReply(deps.gmail, input, context);
				case "answer":
					if (answer === undefined) {
						throw new Error("gmail answer is not offered here");
					}
					return answerMessage(answer, input, context);
			}
		},
	};
}

async function answerMessage(
	deps: GmailAnswerDeps,
	input: GmailInput,
	context: ToolContext,
): Promise<AnswerGmailMessageOutput> {
	const { locale } = context;
	const words = gmailDraftsWords(locale);
	const messageId =
		typeof input.message_id === "string" ? input.message_id.trim() : "";
	if (messageId === "") {
		throw new ToolError(words.failure.messageNotFound);
	}
	const actor = await checkRegistered(deps.users, context.user, locale);
	if (!actor.ok) {
		throw new ToolError(actor.reason, { final: true });
	}
	const requester = {
		platform: actor.user.platform,
		userId: actor.user.userId,
		githubLogin: actor.user.githubLogin,
	};
	const running = await deps.jobs.openJobFor({
		requester,
		provider: "gmail",
		messageId,
	});
	if (running !== null) {
		return { reply: words.alreadyAnswering, status: "in_progress" };
	}
	const mailThreadId = await relay(
		() => deps.gmail.threadToAnswer(context.user, messageId),
		locale,
	);
	const outcome = await deps.starter.start({
		watchId: null,
		requester,
		provider: "gmail",
		messageId,
		mailThreadId,
		repo: deps.repo,
		channel: deps.channel,
		threadId: context.threadId,
		locale,
	});
	return outcome.status === "started"
		? { reply: words.answering(deps.repo), status: "started" }
		: { reply: words.alreadyAnswering, status: "in_progress" };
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
