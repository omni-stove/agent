import type { Env, ThreadFile } from "../types";
import { botIdentity } from "./slack-team";

/**
 * The reaction (a Chat SDK emoji name) put on each post the agent takes up, so that its author sees the post was
 * taken before the reply, which may take a while, is posted: a post that mentions the agent, or one someone put
 * {@link SUMMON_REACTION} on. A post that does neither gets no reaction at all.
 */
export const MENTION_REACTION = "eyes";

/**
 * The reaction (a Chat SDK emoji name, ✅) that replaces {@link MENTION_REACTION} once the agent's reply to the post
 * is posted. It means only that the reply went out: what the reply set going, such as a plan or an implementation
 * in a GitHub Actions run, may still be under way or fail later, and its thread tells of that.
 */
export const DONE_REACTION = "check";

/**
 * The reaction (a Chat SDK emoji name, ❌) that replaces {@link MENTION_REACTION} when the agent could not answer the
 * post: the turn failed, or its reply or what was meant for its author alone could not be posted. Putting
 * {@link SUMMON_REACTION} on the post again has it answered again.
 */
export const FAILED_REACTION = "x";

/**
 * The Slack name of the reaction (🤖) by which someone asks the agent about a post in a public channel, as if they
 * had mentioned it with the post's text. Compared with the reaction's name as Slack sends it, not the Chat SDK's
 * name, so that it does not hang on the SDK's table of emoji.
 */
export const SUMMON_REACTION = "robot_face";

// Slack has two check marks, and which one the Chat SDK writes `check` as is its table's choice, not ours.
const SLACK_TAKEN = new Set(["eyes", "white_check_mark", "heavy_check_mark"]);
const SLACK_FAILED = new Set(["x"]);

/** The part of a chat thread that puts reactions on its posts. The Chat SDK's thread satisfies it. */
export interface ReactingThread {
	readonly id: string;
	readonly adapter: {
		addReaction(
			threadId: string,
			messageId: string,
			emoji: string,
		): Promise<void>;
		removeReaction(
			threadId: string,
			messageId: string,
			emoji: string,
		): Promise<void>;
	};
}

/**
 * Puts {@link MENTION_REACTION} on each of `posts` in `thread`. A reaction that fails is logged and not thrown, as
 * the reply still tells the author the post was taken.
 *
 * @returns The posts that got it, which {@link markReplied} later marks.
 */
export async function acknowledge<T extends { id: string }>(
	thread: ReactingThread,
	posts: readonly T[],
): Promise<T[]> {
	const reacted = await Promise.all(
		posts.map(async (post): Promise<T | null> => {
			try {
				await thread.adapter.addReaction(thread.id, post.id, MENTION_REACTION);
				return post;
			} catch (error) {
				console.warn(`reacting to ${post.id} in ${thread.id} failed`, error);
				return null;
			}
		}),
	);
	return reacted.filter((post) => post !== null) as T[];
}

/**
 * Replaces {@link MENTION_REACTION} on each of `posts` (those {@link acknowledge} returned) with
 * {@link DONE_REACTION} when `replied`, or with {@link FAILED_REACTION} when not. A reaction that cannot be put or
 * taken off is logged and not thrown: the reply is already in the thread.
 */
export async function markReplied(
	thread: ReactingThread,
	posts: readonly { id: string }[],
	replied: boolean,
): Promise<void> {
	await Promise.all(
		posts.map(async (post) => {
			try {
				await thread.adapter.removeReaction(
					thread.id,
					post.id,
					MENTION_REACTION,
				);
			} catch (error) {
				console.warn(
					`taking the reaction off ${post.id} in ${thread.id} failed`,
					error,
				);
			}
			try {
				await thread.adapter.addReaction(
					thread.id,
					post.id,
					replied ? DONE_REACTION : FAILED_REACTION,
				);
			} catch (error) {
				console.warn(
					`marking ${post.id} in ${thread.id} as ${replied ? "replied" : "failed"} failed`,
					error,
				);
			}
		}),
	);
}

/**
 * The part of the Chat SDK's `ReactionEvent` that {@link ChatIngress.reaction} reads. The SDK's event satisfies it.
 */
export interface ChatReaction {
	/** The reaction's name as the platform sent it (Slack: `robot_face`). */
	rawEmoji: string;
	/** `false` when the reaction was taken off. */
	added: boolean;
	/** Who put the reaction on. */
	user: { userId: string; isMe?: unknown };
	/** The Chat SDK thread ID the SDK gave the post; on Slack its channel is the post's. */
	threadId: string;
	/** The ID of the post the reaction is on (Slack: its `ts`). */
	messageId: string;
}

/** Whether `event` asks the agent about its post: {@link SUMMON_REACTION} put on by someone other than the agent. */
export function isSummon(event: ChatReaction): boolean {
	return (
		event.added &&
		event.user.isMe !== true &&
		event.rawEmoji.replace(/^:|:$/g, "") === SUMMON_REACTION
	);
}

/** A post someone asked the agent about with {@link SUMMON_REACTION}, as read from the platform. */
export interface ReactedPost {
	/** The Chat SDK thread ID of the replies to the post: the thread the post is in, or the post's own. */
	threadId: string;
	/** The post's ID (Slack: its `ts`). */
	messageId: string;
	/** The post's text as the platform keeps it. */
	text: string;
	/** The post's files. */
	files: ThreadFile[];
	/** Whether the agent posted it. */
	byAgent: boolean;
	/** Whether the agent has taken it up already: its {@link MENTION_REACTION} or {@link DONE_REACTION} is on it. */
	taken: boolean;
	/** Whether the agent's {@link FAILED_REACTION} is on it. */
	failed: boolean;
}

/** Reads the posts reactions are put on, from the platform. */
export interface ReactedPostReader {
	/**
	 * Reads the post `messageId` in the channel `channelId`.
	 *
	 * @returns The post, or `null` when the channel is not a public channel (a private channel, a DM, a group DM),
	 *   or the post or the channel cannot be found or read by the agent; why is logged.
	 * @throws When the platform fails otherwise.
	 */
	read(channelId: string, messageId: string): Promise<ReactedPost | null>;
}

const SLACK_API = "https://slack.com/api";

/**
 * Slack's errors that mean the agent cannot read the post at all, rather than that Slack failed; the post is then
 * left alone.
 */
const UNREADABLE = new Set([
	"channel_not_found",
	"not_in_channel",
	"thread_not_found",
	"message_not_found",
]);

/**
 * Builds the {@link ReactedPostReader} of Slack: `conversations.info` (scope `channels:read`) tells whether the
 * channel is public, and `conversations.replies` (scope `channels:history`) reads the post, whether it starts a
 * thread or is a reply in one. Who the agent is comes from `auth.test` (`botIdentity`).
 *
 * @param fetcher Defaults to the global `fetch`; tests pass a fake.
 */
export function slackReactedPosts(
	env: Readonly<Partial<Env>>,
	fetcher: typeof fetch = (input, init) => fetch(input, init),
): ReactedPostReader {
	const token = env.SLACK_BOT_TOKEN ?? "";
	const call = async (
		method: string,
		params: Record<string, string>,
	): Promise<Record<string, unknown>> => {
		const response = await fetcher(
			`${SLACK_API}/${method}?${new URLSearchParams(params)}`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
		if (!response.ok) {
			await response.body?.cancel();
			throw new Error(`Slack ${method} answered HTTP ${response.status}`);
		}
		const body = objectOf(await response.json().catch(() => null));
		if (body === null) {
			throw new Error(`Slack ${method} answered no JSON object`);
		}
		return body;
	};
	return {
		async read(channelId, messageId) {
			if (token === "") {
				throw new Error("SLACK_BOT_TOKEN is not set");
			}
			const info = await call("conversations.info", { channel: channelId });
			if (info.ok !== true) {
				return unreadable("conversations.info", info, channelId, messageId);
			}
			const channel = objectOf(info.channel);
			if (
				channel?.is_channel !== true ||
				channel.is_private === true ||
				channel.is_im === true ||
				channel.is_mpim === true
			) {
				console.info(
					`a reaction on ${messageId} in ${channelId} is not in a public channel; ignored`,
				);
				return null;
			}
			const replies = await call("conversations.replies", {
				channel: channelId,
				ts: messageId,
				oldest: messageId,
				latest: messageId,
				inclusive: "true",
				limit: "10",
			});
			if (replies.ok !== true) {
				return unreadable(
					"conversations.replies",
					replies,
					channelId,
					messageId,
				);
			}
			const message = (Array.isArray(replies.messages) ? replies.messages : [])
				.map(objectOf)
				.find((each) => each?.ts === messageId);
			if (message === undefined || message === null) {
				console.info(
					`the post ${messageId} in ${channelId} a reaction is on was not found; ignored`,
				);
				return null;
			}
			const agent = await botIdentity(token, fetcher);
			const threadTs =
				typeof message.thread_ts === "string" && message.thread_ts !== ""
					? message.thread_ts
					: messageId;
			const byAgent =
				(agent.userId !== null && message.user === agent.userId) ||
				(agent.botId !== null && message.bot_id === agent.botId);
			const agentReactions = reactionsBy(message.reactions, agent.userId);
			return {
				threadId: `slack:${channelId}:${threadTs}`,
				messageId,
				text: typeof message.text === "string" ? message.text : "",
				files: slackFiles(message.files, messageId),
				byAgent,
				taken: agentReactions.some((name) => SLACK_TAKEN.has(name)),
				failed: agentReactions.some((name) => SLACK_FAILED.has(name)),
			};
		},
	};
}

function unreadable(
	method: string,
	body: Record<string, unknown>,
	channelId: string,
	messageId: string,
): null {
	const error = String(body.error ?? "unexpected response");
	if (!UNREADABLE.has(error)) {
		throw new Error(`Slack ${method} failed: ${error}`);
	}
	console.info(
		`the post ${messageId} in ${channelId} a reaction is on cannot be read (${method}: ${error}); ignored`,
	);
	return null;
}

/** Returns the Slack names of the reactions on a message that `userId` put on; none without `userId`. */
function reactionsBy(reactions: unknown, userId: string | null): string[] {
	if (userId === null || !Array.isArray(reactions)) {
		return [];
	}
	return reactions.flatMap((reaction) => {
		const each = objectOf(reaction);
		return typeof each?.name === "string" &&
			Array.isArray(each.users) &&
			each.users.includes(userId)
			? [each.name]
			: [];
	});
}

/** Returns a Slack message's `files` as the conversation takes them. */
function slackFiles(files: unknown, messageId: string): ThreadFile[] {
	if (!Array.isArray(files)) {
		return [];
	}
	return files.flatMap((file): ThreadFile[] => {
		const each = objectOf(file);
		if (each === null) {
			return [];
		}
		const url = typeof each.url_private === "string" ? each.url_private : "";
		const id = typeof each.id === "string" ? each.id : "";
		if (url === "" && id === "") {
			return [];
		}
		return [
			{
				name: (typeof each.name === "string" ? each.name.trim() : "") || "file",
				mimeType:
					typeof each.mimetype === "string" && each.mimetype !== ""
						? each.mimetype
						: null,
				size:
					typeof each.size === "number" && Number.isFinite(each.size)
						? each.size
						: null,
				url,
				...(url === "" ? { fileId: id } : {}),
				messageId,
			},
		];
	});
}

/**
 * Claims a post for one answer to {@link SUMMON_REACTION}, so that the same event delivered twice, or a second
 * person's reaction while the first is being answered, is not answered again.
 */
export interface ReactionClaims {
	/** @returns `true` if `key` was not claimed and is now; `false` if it already was. */
	claim(key: string): Promise<boolean>;
	/** Gives up the claim of `key`, so that the post can be answered again. */
	release(key: string): Promise<void>;
}

/**
 * How long a claim of {@link ReactionClaims} lasts. Past it, the agent's {@link MENTION_REACTION} or
 * {@link DONE_REACTION} on the post keeps it from being answered again.
 */
export const REACTION_CLAIM_TTL_MS = 60 * 60 * 1000;

/**
 * Returns {@link ReactionClaims} kept in this isolate's memory, for an ingress given none: they hold only while it
 * lives, which the single ingress Agent does across the events of one post.
 *
 * @param now Defaults to `Date.now`.
 */
export function memoryReactionClaims(
	now: () => number = Date.now,
): ReactionClaims {
	const claims = new Map<string, number>();
	return {
		async claim(key) {
			const at = now();
			for (const [each, expiresAt] of claims) {
				if (expiresAt <= at) {
					claims.delete(each);
				}
			}
			if (claims.has(key)) {
				return false;
			}
			claims.set(key, at + REACTION_CLAIM_TTL_MS);
			return true;
		},
		async release(key) {
			claims.delete(key);
		},
	};
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
