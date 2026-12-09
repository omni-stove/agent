import type { ThreadHistoryReader } from "../../chat-history/types";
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
}

// The whole thread goes into every later round of the turn; a channel-sized thread would push the turn's
// cost up and the posts out of the model's attention, so it is cut.
const MAX_SHOWN_MESSAGES = 100;
const MAX_TEXT_LENGTH = 3000;

/**
 * Builds the conversation tool `read_this_thread`, which reads the posts of the thread the turn is in from its
 * platform with `reader`, so that the model can summarize the thread or write minutes of it, including the posts
 * that did not mention the agent and so are not in the conversation's history. Writing the summary out to a
 * document is left to the document tools; this tool only reads.
 *
 * @param deps `reader` is the reader of the turn's platform (see `threadHistoryFor`); offer the tool only where
 *   there is one.
 */
export function readThisThreadTool(deps: {
	reader: ThreadHistoryReader;
}): ConversationTool<Record<string, never>, ReadThisThreadOutput> {
	return {
		name: "read_this_thread",
		description: [
			"Read every post of the thread you are in, oldest first, including those that did not mention you.",
			"Use it to summarize the thread or to write its minutes.",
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
