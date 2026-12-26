/**
 * How many channels one read takes.
 *
 * @feature channel_history
 */
export const MAX_HISTORY_CHANNELS = 5;

/**
 * How many days one read covers at most.
 *
 * @feature channel_history
 */
export const MAX_HISTORY_DAYS = 31;

/**
 * A read of channels that is refused as a whole: more channels or a longer period than one read takes, or a period
 * that ends before it starts. Its message is a sentence in the thread's language.
 */
export class ChannelHistoryError extends Error {
	override readonly name = "ChannelHistoryError";
	/** `true` when the caller can fix it by asking again with other channels or another period. */
	readonly input: boolean;

	constructor(message: string, options?: { input?: boolean }) {
		super(message);
		this.input = options?.input === true;
	}
}

/** What {@link ChannelHistoryReader.read} reads. */
export interface ChannelHistoryRequest {
	/**
	 * The platform's user ID of whoever asks. A channel they could not open themselves (as a guest, one they are not
	 * a member of) is refused, as the bot can read more than they can.
	 */
	requesterId: string;
	/**
	 * The channels, each as its ID (`C0123ABCD`), its mention (`<#C0123ABCD|dev>`) or its name (`#dev` or `dev`).
	 * Each is listed in the result as given.
	 */
	channels: readonly string[];
	/** The start of the period, as Unix epoch milliseconds (inclusive). */
	from: number;
	/** The end of the period, as Unix epoch milliseconds (exclusive). */
	until: number;
	/**
	 * Keeps only the posts in the period by this user ID, e.g. for a weekly report of one's own posts; the
	 * threads' first posts outside the period and the replies after it are dropped too. Absent keeps every post.
	 */
	authorId?: string;
}

/**
 * Where a post falls against the period: `before` is the first post of a thread that started before the period and
 * got a reply in it, `after` a reply to such a thread or to a thread of the period posted after the period's end.
 */
export type PostPeriod = "before" | "during" | "after";

/** One post of a channel or of one of its threads. */
export interface ChannelPost {
	/** The platform's ID of the post (Slack's `ts`), which orders the posts of a channel by time. */
	id: string;
	/** The ID of the thread's first post when the post is in a thread (the first post included), else `null`. */
	threadId: string | null;
	/** The poster's user ID (a bot's ID for a bot's post), or `null` when the platform gave none. */
	authorId: string | null;
	/** The name the poster goes by, or `null` when it could not be found. */
	authorName: string | null;
	/** The post's text as the platform keeps it, mentions and markup included. */
	text: string;
	/** When it was posted, as an ISO 8601 instant. */
	postedAt: string;
	/** The link that opens the post (inside its thread for a reply). */
	link: string;
	/** The reactions on the post now, each with the user IDs that reacted with it. */
	reactions: { name: string; userIds: string[] }[];
	/** How many replies the thread has, on a thread's first post; `0` on any other post. */
	replyCount: number;
	period: PostPeriod;
}

/** One channel that was read. */
export interface ChannelRead {
	/** The channel as the request named it. */
	asked: string;
	id: string;
	/** The channel's name without `#`, or `null` when the platform gave none. */
	name: string | null;
	/** The link that opens the channel. */
	link: string;
	/** The posts, oldest first, replies placed by their own time among the channel's posts. */
	posts: ChannelPost[];
	/** `true` when posts of the period were left out because a limit was reached. */
	truncated: boolean;
}

/**
 * Why a channel was not read: `refused` (it is not a public channel of the workspace, or the asker may not open
 * it), `not_member` (the bot is not in it), `not_found`, `rate_limited` (the platform asked to wait longer than a
 * read waits), or `failed`.
 */
export type UnreadableKind =
	| "refused"
	| "not_member"
	| "not_found"
	| "rate_limited"
	| "failed";

/** One channel that was not read. */
export interface UnreadableChannel {
	/** The channel as the request named it. */
	asked: string;
	kind: UnreadableKind;
	/** Why, as a sentence in the thread's language, with what to do about it when there is something. */
	reason: string;
}

/** What {@link ChannelHistoryReader.read} returns. */
export interface ChannelHistory {
	/** The channels read, in the order asked. */
	channels: ChannelRead[];
	/** The channels not read, in the order asked. */
	unreadable: UnreadableChannel[];
}

/**
 * Reads the posts of chat channels over a period, the replies of their threads included, for the conversation's
 * `channel_history` and for drafting a weekly report from one's own posts.
 */
export interface ChannelHistoryReader {
	/**
	 * Reads every channel asked that can be read. A channel that cannot be is listed in `unreadable` with its reason
	 * rather than failing the read, so that what was read is returned.
	 *
	 * @throws {ChannelHistoryError} When the request asks more than one read takes (`input: true`).
	 */
	read(request: ChannelHistoryRequest): Promise<ChannelHistory>;
}
