import type {
	MeetingSummary,
	ThreadHistoryReader,
	ThreadPost,
} from "../../chat-history/types";
import type { SlackThreadReader } from "../../references/slack";
import type { ChatUser, ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { chatThreadWords } from "./lookup-messages";
import { jstMinute } from "./search-messages";

/**
 * What `chat_thread` does. `read_this` reads the thread the turn is in; `read_linked` reads the Slack thread a
 * message link points into.
 */
export type ChatThreadOperation = "read_this" | "read_linked";

/** The input of `chat_thread`, as the model sends it. `url` is read by `read_linked` only. */
export interface ChatThreadInput {
	operation: ChatThreadOperation;
	url?: string;
}

/** One post of the turn's own thread, as `read_this` shows it to the model. */
export interface ShownThreadPost {
	/** The poster's name, or their user ID when the name is not known; `null` when the platform gave neither. */
	author: string | null;
	text: string;
	/** When it was posted, in JST (`YYYY-MM-DD HH:mm`); empty when the platform gave no time. */
	posted_at: string;
}

/** What `read_this` returns to the model. */
export interface ThisThreadOutput {
	/** The thread's posts, oldest first. */
	messages: ShownThreadPost[];
	/** `true` when later posts were left out or a post's text was cut. */
	truncated: boolean;
	/** In a Teams meeting chat, the notes and action items Microsoft 365 Copilot wrote, when it wrote any. */
	meeting_summary?: {
		notes: MeetingSummary["notes"];
		action_items: MeetingSummary["actionItems"];
	};
}

/** One message of a linked Slack thread, as `read_linked` shows it to the model. */
export interface ShownSlackMessage {
	ts: string;
	/** The poster's Slack user ID, or the bot's ID for a bot's post; `null` when Slack gives neither. */
	user: string | null;
	text: string;
	/** `true` on the message the link names. */
	linked?: true;
}

/** What `read_linked` returns to the model. */
export interface LinkedThreadOutput {
	channel: { id: string; name: string | null };
	messages: ShownSlackMessage[];
	/** `true` when messages of the thread were left out. */
	truncated: boolean;
}

/** What `chat_thread` returns to the model: the output of its operation. */
export type ChatThreadOutput = ThisThreadOutput | LinkedThreadOutput;

/** What {@link chatThreadTool} needs; each reader left out takes its operation away. */
export interface ChatThreadToolDeps {
	/** The reader of the turn's platform for `read_this` (see `threadHistoryFor`). */
	thisThread?: ThreadHistoryReader;
	/** Reads a linked Slack thread with the caller's permissions for `read_linked`; give it to Slack users only. */
	linked?: SlackThreadReader;
}

// The whole thread goes into every later round of the turn; a channel-sized thread would push the turn's
// cost up and the posts out of the model's attention, so it is cut.
const MAX_SHOWN_MESSAGES = 100;
const MAX_TEXT_LENGTH = 3000;
// A meeting's transcript is bounded by its whole length instead, as it splits into many more and more uneven
// stretches than a thread has posts. An hour of talk is about 20,000 characters in Japanese and 55,000 in English;
// this keeps an hour whole in either.
const MAX_TRANSCRIPT_LENGTH = 60_000;

/**
 * Builds the conversation tool `chat_thread`, which reads a chat thread for the model and takes which one as
 * `operation`:
 *
 * - `read_this` reads the posts of the thread the turn is in from its platform, so that the model can summarize the
 *   thread or write minutes of it, including the posts that did not mention the agent and so are not in the
 *   conversation's history. In a Teams meeting chat it reads the meeting's transcript instead, one entry per stretch
 *   spoken by one speaker, with the notes and action items Microsoft 365 Copilot wrote about the meeting when the
 *   reader gives them.
 * - `read_linked` reads the Slack thread a message permalink points into, with the caller's permissions
 *   ({@link SlackThreadReader}), so the model can answer about a linked post (a link pasted with 「これ対応済み？」 or
 *   「このリンクのスレッドを要約して」). The message the link names is given even when it falls past the cut. Only
 *   Slack users get it, since only they can be checked against the channel's members.
 *
 * Posts are cut at {@link MAX_SHOWN_MESSAGES}, each at {@link MAX_TEXT_LENGTH} characters; a transcript at
 * {@link MAX_TRANSCRIPT_LENGTH} characters in all. Nothing read is stored: writing a summary out to a document is
 * left to the document tools, and making a linked thread a material of a request to `reference`'s `add`.
 *
 * The input schema and the description follow `deps`: an operation whose reader is left out is not offered, and
 * `url` is shown only with `read_linked`. Register it only when at least one reader is given.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an operation not offered or an empty link (the model can fix it); a thread
 *   the platform does not let it read comes back as the reader's error.
 * @feature chat_thread
 */
export function chatThreadTool(
	deps: ChatThreadToolDeps,
): ConversationTool<ChatThreadInput, ChatThreadOutput> {
	const { thisThread, linked } = deps;
	const operations: readonly ChatThreadOperation[] = [
		...(thisThread !== undefined ? (["read_this"] as const) : []),
		...(linked !== undefined ? (["read_linked"] as const) : []),
	];
	return {
		name: "chat_thread",
		description: [
			...(thisThread !== undefined
				? [
						"read_this reads every post of the thread you are in, oldest first, including those that did not mention you.",
						"In a Teams meeting chat, read_this reads the meeting's transcript instead: one message per stretch a speaker spoke, author being the speaker.",
						"When Microsoft 365 Copilot summarized the meeting, its notes and action items (with owners) come as meeting_summary; use them as a guide and check them against the transcript.",
						"Use read_this to summarize this thread or the meeting, or to write its minutes.",
					]
				: []),
			...(linked !== undefined
				? [
						"read_linked reads the Slack thread a message link pasted in the posts points into; the message the link names comes marked linked.",
					]
				: []),
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...operations],
					description: [
						...(thisThread !== undefined
							? ["read_this: read the thread you are in;"]
							: []),
						...(linked !== undefined
							? [
									"read_linked: read the Slack thread of the message link url;",
								]
							: []),
					]
						.join(" ")
						.replace(/;$/, "."),
				},
				...(linked !== undefined
					? {
							url: {
								type: "string",
								description:
									"For read_linked: the Slack message link, as pasted. Required.",
							},
						}
					: {}),
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const operation = operations.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					chatThreadWords(context.locale).unknownOperation(
						String(JSON.stringify(input.operation)),
						operations,
					),
				);
			}
			switch (operation) {
				case "read_this":
					if (thisThread === undefined) {
						throw new Error(
							"the operation read_this is offered without the thread's reader",
						);
					}
					return readThis(thisThread, context.threadId);
				case "read_linked": {
					if (linked === undefined) {
						throw new Error(
							"the operation read_linked is offered without the linked thread's reader",
						);
					}
					const url = typeof input.url === "string" ? input.url.trim() : "";
					if (url === "") {
						throw new ToolError(chatThreadWords(context.locale).emptyLink);
					}
					return readLinked(linked, url, context.user);
				}
			}
		},
	};
}

/** Reads the turn's own thread `threadId` with `reader` for `read_this`. */
async function readThis(
	reader: ThreadHistoryReader,
	threadId: string,
): Promise<ThisThreadOutput> {
	const history = await reader.readThread(threadId, MAX_SHOWN_MESSAGES);
	if (history.transcript === true) {
		const shown = shownTranscript(history.posts, history.truncated);
		return history.meetingSummary === undefined
			? shown
			: {
					...shown,
					meeting_summary: {
						notes: history.meetingSummary.notes,
						action_items: history.meetingSummary.actionItems,
					},
				};
	}
	const shown = history.posts.slice(0, MAX_SHOWN_MESSAGES);
	let cut = history.truncated || history.posts.length > shown.length;
	const messages = shown.map((post) => {
		const text = cutText(post.text);
		if (text.cut) {
			cut = true;
		}
		return {
			author: post.authorName ?? post.authorId,
			text: text.text,
			posted_at: jstMinute(post.postedAt),
		};
	});
	return { messages, truncated: cut };
}

/** Reads the Slack thread `url` points into with `reader`, as `user`, for `read_linked`. */
async function readLinked(
	reader: SlackThreadReader,
	url: string,
	user: ChatUser,
): Promise<LinkedThreadOutput> {
	const thread = await reader.readThread(url, user);
	const shown = thread.messages.map((message) => showSlackMessage(message));
	let messages = shown.slice(0, MAX_SHOWN_MESSAGES);
	const named = shown.find((message) => message.ts === thread.linkedTs);
	if (named !== undefined && !messages.includes(named)) {
		messages = [...messages, named];
	}
	for (const message of messages) {
		if (message.ts === thread.linkedTs) {
			message.linked = true;
		}
	}
	return {
		channel: thread.channel,
		messages,
		truncated: thread.truncated || shown.length > messages.length,
	};
}

/** Cuts one post's `text` at {@link MAX_TEXT_LENGTH} characters, telling whether it was cut. */
function cutText(text: string): { text: string; cut: boolean } {
	const chars = [...text];
	return chars.length <= MAX_TEXT_LENGTH
		? { text, cut: false }
		: { text: `${chars.slice(0, MAX_TEXT_LENGTH).join("")}…`, cut: true };
}

function showSlackMessage(message: Record<string, unknown>): ShownSlackMessage {
	const user =
		typeof message.user === "string"
			? message.user
			: typeof message.bot_id === "string"
				? message.bot_id
				: null;
	return {
		ts: typeof message.ts === "string" ? message.ts : "",
		user,
		text: cutText(typeof message.text === "string" ? message.text : "").text,
	};
}

/**
 * Shows a transcript's entries until {@link MAX_TRANSCRIPT_LENGTH} characters of text, cutting the entry that
 * crosses it and leaving out the rest.
 */
function shownTranscript(
	posts: ThreadPost[],
	truncated: boolean,
): ThisThreadOutput {
	const messages: ShownThreadPost[] = [];
	let left = MAX_TRANSCRIPT_LENGTH;
	let cut = truncated;
	for (const post of posts) {
		if (left <= 0) {
			cut = true;
			break;
		}
		const chars = [...post.text];
		const fits = chars.length <= left;
		messages.push({
			author: post.authorName ?? post.authorId,
			text: fits ? post.text : `${chars.slice(0, left).join("")}…`,
			posted_at: jstMinute(post.postedAt),
		});
		if (!fits) {
			cut = true;
			break;
		}
		left -= chars.length;
	}
	return { messages, truncated: cut };
}
