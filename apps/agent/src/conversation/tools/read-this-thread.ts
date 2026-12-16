import type {
	MeetingSummary,
	ThreadHistoryReader,
	ThreadPost,
} from "../../chat-history/types";
import type { ConversationTool } from "../../types";
import { jstMinute } from "./search-messages";

/** One post of the thread, as the model sees it. */
export interface ShownThreadPost {
	/** The poster's name, or their user ID when the name is not known; `null` when the platform gave neither. */
	author: string | null;
	text: string;
	/** When it was posted, in JST (`YYYY-MM-DD HH:mm`); empty when the platform gave no time. */
	posted_at: string;
}

/** What `read_this_thread` returns to the model. */
export interface ReadThisThreadOutput {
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

// The whole thread goes into every later round of the turn; a channel-sized thread would push the turn's
// cost up and the posts out of the model's attention, so it is cut.
const MAX_SHOWN_MESSAGES = 100;
const MAX_TEXT_LENGTH = 3000;
// A meeting's transcript is bounded by its whole length instead, as it splits into many more and more uneven
// stretches than a thread has posts. An hour of talk is about 20,000 characters in Japanese and 55,000 in English;
// this keeps an hour whole in either.
const MAX_TRANSCRIPT_LENGTH = 60_000;

/**
 * Builds the conversation tool `read_this_thread`, which reads the posts of the thread the turn is in from its
 * platform with `reader`, so that the model can summarize the thread or write minutes of it, including the posts
 * that did not mention the agent and so are not in the conversation's history. In a Teams meeting chat it reads the
 * meeting's transcript instead, one entry per stretch spoken by one speaker, with the notes and action items
 * Microsoft 365 Copilot wrote about the meeting when the reader gives them. Writing the summary out to a document
 * is left to the document tools; this tool only reads.
 *
 * Posts are cut at {@link MAX_SHOWN_MESSAGES}, each at {@link MAX_TEXT_LENGTH} characters; a transcript at
 * {@link MAX_TRANSCRIPT_LENGTH} characters in all.
 *
 * @param deps `reader` is the reader of the turn's platform (see `threadHistoryFor`); offer the tool only where
 *   there is one.
 * @feature read_this_thread
 */
export function readThisThreadTool(deps: {
	reader: ThreadHistoryReader;
}): ConversationTool<Record<string, never>, ReadThisThreadOutput> {
	return {
		name: "read_this_thread",
		description: [
			"Read every post of the thread you are in, oldest first, including those that did not mention you.",
			"In a Teams meeting chat, read the meeting's transcript instead: one message per stretch a speaker spoke, author being the speaker.",
			"When Microsoft 365 Copilot summarized the meeting, its notes and action items (with owners) come as meeting_summary; use them as a guide and check them against the transcript.",
			"Use it to summarize the thread or the meeting, or to write its minutes.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const history = await deps.reader.readThread(
				context.threadId,
				MAX_SHOWN_MESSAGES,
			);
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
				const chars = [...post.text];
				if (chars.length > MAX_TEXT_LENGTH) {
					cut = true;
				}
				return {
					author: post.authorName ?? post.authorId,
					text:
						chars.length <= MAX_TEXT_LENGTH
							? post.text
							: `${chars.slice(0, MAX_TEXT_LENGTH).join("")}…`,
					posted_at: jstMinute(post.postedAt),
				};
			});
			return { messages, truncated: cut };
		},
	};
}

/**
 * Shows a transcript's entries until {@link MAX_TRANSCRIPT_LENGTH} characters of text, cutting the entry that
 * crosses it and leaving out the rest.
 */
function shownTranscript(
	posts: ThreadPost[],
	truncated: boolean,
): ReadThisThreadOutput {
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
