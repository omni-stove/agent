/**
 * A thread whose posts could not be read for a reason the user can act on. Its message is a sentence in the
 * thread's language that the conversation relays as is.
 */
export class ChatHistoryError extends Error {
	override readonly name = "ChatHistoryError";
}

/** One post of a thread, as the platform keeps it. */
export interface ThreadPost {
	/** The poster's user ID on the platform (a bot's ID for a bot's post), or `null` when the platform gave none. */
	authorId: string | null;
	/** The name the poster goes by, or `null` when it could not be found. */
	authorName: string | null;
	/** The post's text as the platform keeps it, mentions and markup included. */
	text: string;
	/** When it was posted, as an ISO 8601 instant; empty when the platform gave no time. */
	postedAt: string;
}

/** What {@link ThreadHistoryReader.readThread} returns. */
export interface ThreadHistory {
	/**
	 * The thread's posts, oldest first, at most the `maxPosts` asked for; for a transcript, its stretches by one
	 * speaker each, oldest first, not bounded by `maxPosts`.
	 */
	posts: ThreadPost[];
	/** `true` when the thread has later posts than `posts` holds. */
	truncated: boolean;
	/**
	 * `true` when `posts` are a meeting's transcript rather than a thread's posts, so that the caller bounds it by
	 * its whole length: a meeting's stretches by one speaker are many more and of more uneven length than posts.
	 */
	transcript?: boolean;
	/**
	 * The notes and action items the meeting platform's AI (Microsoft 365 Copilot) wrote about the meeting of a
	 * transcript; absent when it wrote none or they could not be read.
	 */
	meetingSummary?: MeetingSummary;
}

/** A meeting's notes and action items as the meeting platform's AI wrote them. */
export interface MeetingSummary {
	/** The topics of the meeting, each with what was said about it. */
	notes: {
		title: string;
		text: string;
		subpoints: { title: string; text: string }[];
	}[];
	/** The follow-ups, with the display name of who takes each, or `null` when none was named. */
	actionItems: { title: string; text: string; owner: string | null }[];
}

/**
 * Reads the posts of a chat thread from its platform, beyond the turns that mentioned the agent, which are all the
 * conversation's history keeps; in a Teams meeting chat, the transcript of the meeting instead, with Copilot's notes
 * when there are any.
 */
export interface ThreadHistoryReader {
	/**
	 * @param threadId The Chat SDK thread ID of the thread to read; a reader refuses other platforms' threads.
	 * @param maxPosts How many posts to return at most, from the oldest. A transcript (`transcript: true`) is
	 *   returned whole, and the caller cuts it by length.
	 * @throws {ChatHistoryError} When the thread cannot be read for a reason the user can act on.
	 */
	readThread(threadId: string, maxPosts: number): Promise<ThreadHistory>;
}
