import type { ChatUser } from "../types";

/**
 * A search that could not be done for a reason the user can act on. Its message is a sentence in the thread's
 * language that the conversation relays as is.
 */
export class ChatSearchError extends Error {
	override readonly name = "ChatSearchError";
}

/** What to search for, as `search_messages` passes it on. */
export interface ChatSearchQuery {
	/** The words to look for; never empty. */
	text: string;
	/** The first day (JST, `YYYY-MM-DD`) to include, or `null` for no lower bound. */
	after: string | null;
	/** The last day (JST, `YYYY-MM-DD`) to include, or `null` for no upper bound. */
	before: string | null;
	/** `relevance` puts the best matches first, `newest` the latest posts. */
	sort: "relevance" | "newest";
}

/** One post that matched. */
export interface ChatSearchHit {
	channel: { id: string; name: string | null };
	author: { id: string | null; name: string | null };
	/** The post's text, cut to {@link MAX_HIT_TEXT_LENGTH} characters. */
	text: string;
	/** When it was posted, as an ISO 8601 instant. */
	postedAt: string;
	/** A link that opens the post, or `null` when the platform gave none. */
	url: string | null;
}

/** Searches the posts of the workspace or server the requester belongs to, within what they may read. */
export interface MessageSearcher {
	/**
	 * @param requester The user who asked; a searcher refuses users of other platforms.
	 * @param actionToken Slack's `action_token` from the event of the requester's post, which Slack requires for a
	 *   search with a bot token; `null` when the post carried none. Other platforms ignore it.
	 * @returns The matching posts, best or newest first.
	 * @throws {ChatSearchError} When the search cannot be done for a reason the user can act on.
	 */
	search(
		query: ChatSearchQuery,
		requester: ChatUser,
		actionToken: string | null,
	): Promise<ChatSearchHit[]>;
}

// Every hit goes into each later round of the turn, so a long post is cut rather than shown whole.
export const MAX_HIT_TEXT_LENGTH = 500;

/** Returns `text` cut to {@link MAX_HIT_TEXT_LENGTH} characters, with `…` when it was cut. */
export function clipHitText(text: string): string {
	const chars = [...text];
	return chars.length <= MAX_HIT_TEXT_LENGTH
		? text
		: `${chars.slice(0, MAX_HIT_TEXT_LENGTH).join("")}…`;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Returns the bounds of a query's days as Unix epoch milliseconds.
 *
 * @returns `from` is the start of `after` (JST), `until` the end of `before` (the next day's start, exclusive);
 *   each is `null` when the query sets no such bound.
 */
export function dayBounds(query: ChatSearchQuery): {
	from: number | null;
	until: number | null;
} {
	return {
		from: query.after === null ? null : startOfJstDay(query.after),
		until: query.before === null ? null : startOfJstDay(query.before) + DAY_MS,
	};
}

function startOfJstDay(day: string): number {
	return Date.parse(`${day}T00:00:00Z`) - JST_OFFSET_MS;
}
