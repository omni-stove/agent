import type { ChatChannel } from "../channels/resolver";
import { platformOfThread } from "../chat/platforms";
import { mention } from "../questions/card";
import { relayWords } from "./messages";
import type { RelayStore } from "./store";

/**
 * Returns how a chat message names `channel`: Slack's and Discord's channel mention (`<#C1>`), which each shows as
 * the channel's name; on Teams, which has none, its ID.
 */
export function channelMention(channel: ChatChannel): string {
	return channel.platform === "teams"
		? channel.channelId
		: `<#${channel.channelId}>`;
}

/** A reply in a thread, as {@link notifyRelayReply} is told of it. */
export interface RelayReply {
	/** The Chat SDK thread ID the reply is in. */
	threadId: string;
	/** The platform's ID of the reply (Slack: its `ts`). */
	messageId: string;
}

/** What {@link notifyRelayReply} needs. */
export interface RelayReplyDeps {
	/** D1's `relays`. */
	store: Pick<RelayStore, "claimReply" | "releaseReply">;
	/** Posts Markdown to the thread `threadId` (`IngressAgent.postToThread`). */
	post: (threadId: string, markdown: string) => Promise<void>;
	/**
	 * Asked only once the reply is known to be the first in a delivered post's thread, so that a check costing an
	 * external call is not paid for every other post. When it answers `false` the claim is taken back and the reply
	 * is ignored. Defaults to allowing every reply.
	 */
	allow?: () => Promise<boolean>;
}

/**
 * Tells the thread a post was delivered from (`reminder`'s `send`) that the post got its first reply: posts there,
 * in that thread's language, a mention of who asked for it and a link to the reply. Call it for every reply people
 * (not the agent) post in a thread; a thread that is no delivered post's, and every reply after the first, are
 * ignored.
 *
 * The first reply is claimed in D1 before posting, so that two replies at once are not both told; when the post
 * fails, the claim is taken back so that the next reply (or a retry of this one) is told instead.
 *
 * @returns `true` when the source thread was told, `false` when the reply was ignored.
 * @throws When posting to the source thread fails, after taking the claim back.
 * @feature reminder
 */
export async function notifyRelayReply(
	deps: RelayReplyDeps,
	reply: RelayReply,
): Promise<boolean> {
	if (reply.messageId === "") {
		return false;
	}
	const relay = await deps.store.claimReply(reply.threadId, reply.messageId);
	if (relay === null) {
		return false;
	}
	if (deps.allow !== undefined && !(await deps.allow())) {
		await deps.store.releaseReply(reply.threadId, reply.messageId);
		return false;
	}
	const platform = platformOfThread(reply.threadId);
	const link =
		platform?.messageLink(reply.threadId, reply.messageId) ??
		platform?.parseThreadId(reply.threadId)?.url ??
		null;
	if (link === null) {
		await deps.store.releaseReply(reply.threadId, reply.messageId);
		throw new Error(
			`cannot link to reply ${reply.messageId} in ${reply.threadId}`,
		);
	}
	const markdown = relayWords(relay.locale).replied(
		mention(relay.requestedBy),
		channelMention(relay.channel),
		link,
	);
	try {
		await deps.post(relay.sourceThreadId, markdown);
	} catch (error) {
		await deps.store.releaseReply(reply.threadId, reply.messageId);
		throw error;
	}
	return true;
}
