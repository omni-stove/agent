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
	/** The thread's posts, oldest first, at most the `maxPosts` asked for. */
	posts: ThreadPost[];
	/** `true` when the thread has later posts than `posts` holds. */
	truncated: boolean;
}

/**
 * Reads the posts of a chat thread from its platform, beyond the turns that mentioned the agent, which are all the
 * conversation's history keeps.
 */
export interface ThreadHistoryReader {
	/**
	 * @param threadId The Chat SDK thread ID of the thread to read; a reader refuses other platforms' threads.
	 * @param maxPosts How many posts to return at most, from the oldest.
	 * @throws {ChatHistoryError} When the thread cannot be read for a reason the user can act on.
	 */
	readThread(threadId: string, maxPosts: number): Promise<ThreadHistory>;
}
