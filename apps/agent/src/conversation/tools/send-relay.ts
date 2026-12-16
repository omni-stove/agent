import type { ChatChannel } from "../../channels/resolver";
import { platformOfThread } from "../../chat/platforms";
import { mention } from "../../questions/card";
import type { RelayChannelCheck } from "../../relays/channels";
import { relayWords } from "../../relays/messages";
import { channelMention } from "../../relays/relays";
import type { RelayStore } from "../../relays/store";
import type { ChatUser, Platform, ToolContext } from "../../types";
import { isPlatformId, mentionedUserId } from "../../users/registry";
import { ToolError } from "../errors";

// The post carries the text, the mentions and the line of who asked, and Discord takes at most 2000 characters,
// so the assembled post is checked as well as the text.
export const MAX_RELAY_TEXT_LENGTH = 1500;
export const MAX_RELAY_POST_LENGTH = 2000;
export const MAX_RELAY_RECIPIENTS = 20;

// Slack writes a channel's mention as `<#C1|name>` or `<#C1>`, Discord as `<#1>`.
const CHANNEL_MENTION = /^<#([^|>\s]+)(?:\|[^>]*)?>$/;
// A channel's name (「#general」) passes for an ID on its own, and would be refused as a channel that cannot be
// checked rather than sent back to the model to take the ID from the mention.
const CHANNEL_ID: Readonly<Record<Platform, RegExp>> = {
	slack: /^[CGD][A-Z0-9]{2,}$/,
	discord: /^\d{5,}$/,
	teams: /^\S+$/,
};

/** The input of `reminder`'s `send`, as the model sends it. */
export interface SendRelayInput {
	/** What to deliver, written by the model from the thread's conclusion. */
	text?: string;
	/** The channel's ID, or its mention as written in the post. */
	channel_id?: string;
	/** The chat user IDs (or mentions) of the people to mention in the delivered post. */
	recipient_user_ids?: string[];
}

/** What `reminder`'s `send` returns to the model. */
export interface SendRelayOutput {
	/** The line to post to the thread. */
	reply: string;
	/** The channel it was delivered to. */
	channel_id: string;
	/** A link to the delivered post, or `null` when the platform gives none. */
	url: string | null;
}

/** What {@link sendRelay} needs. */
export interface SendRelayDeps {
	/** Tells whether a channel is a public one of the agent's workspace or server (`relayChannelCheckFor`). */
	check: RelayChannelCheck;
	/**
	 * Posts Markdown at the top level of `channel`, in the agent's name (`ChatIngress.postToChannel`).
	 *
	 * @returns The thread ID of the replies to the post.
	 */
	post: (channel: ChatChannel, markdown: string) => Promise<string>;
	/** D1's `relays`, where the delivered post is recorded with the thread it was asked from. */
	store: Pick<RelayStore, "record">;
}

/**
 * Delivers `text` at once to the top level of another channel, in the agent's name, with a mention of who asked
 * and a link to the thread it was asked from, mentioning `recipient_user_ids` when given. The `send` operation of
 * the `reminder` tool runs it; anyone in the thread may.
 *
 * The channel is taken on the user's platform and must be a public channel of the workspace or server the agent is
 * in (`deps.check`); a private channel, a DM, or one that cannot be checked is refused with the reason, and nothing
 * is posted. The delivered post is then recorded in `relays`, so that its first reply can be told back to the
 * thread (`notifyRelayReply`).
 *
 * @returns The reply that tells where it was delivered, in the thread's language, and a link to the post.
 * @throws {ToolError} When the text is empty or longer than {@link MAX_RELAY_TEXT_LENGTH}, the channel or a
 *   recipient is missing or unreadable, more than {@link MAX_RELAY_RECIPIENTS} people are named, or (final) the
 *   channel is refused as above.
 * @feature reminder
 */
export async function sendRelay(
	deps: SendRelayDeps,
	input: SendRelayInput,
	context: Pick<ToolContext, "threadId" | "user" | "locale">,
): Promise<SendRelayOutput> {
	const { user, locale } = context;
	const words = relayWords(locale);
	const text = typeof input.text === "string" ? input.text.trim() : "";
	if (text === "") {
		throw new ToolError(words.emptyText);
	}
	if (text.length > MAX_RELAY_TEXT_LENGTH) {
		throw new ToolError(words.textTooLong(MAX_RELAY_TEXT_LENGTH));
	}
	const channel: ChatChannel = {
		platform: user.platform,
		channelId: readChannelId(user.platform, input.channel_id, words),
	};
	const recipients = readRecipients(user, input.recipient_user_ids, words);
	const named = channelMention(channel);
	const verdict = await deps.check(channel);
	if (!verdict.ok) {
		throw new ToolError(words.refused(named, verdict.reason), {
			final: true,
		});
	}
	const source =
		platformOfThread(context.threadId)?.parseThreadId(context.threadId)?.url ??
		null;
	const post = words.post(
		recipients.length === 0 ? null : recipients.map(mention).join(" "),
		text,
		mention(user),
		source,
	);
	if (post.length > MAX_RELAY_POST_LENGTH) {
		throw new ToolError(
			words.textTooLong(
				Math.max(0, text.length - (post.length - MAX_RELAY_POST_LENGTH)),
			),
		);
	}
	const threadId = await deps.post(channel, post);
	try {
		await deps.store.record({
			channel,
			threadId,
			sourceThreadId: context.threadId,
			requestedBy: user,
			locale,
		});
	} catch (error) {
		// The post is out and cannot be taken back; failing the call would only make the model deliver it twice.
		console.error(
			`delivered to ${threadId} from ${context.threadId}, but could not record it; its replies will not be told`,
			error,
		);
	}
	const url = platformOfThread(threadId)?.parseThreadId(threadId)?.url ?? null;
	return {
		reply: words.delivered(named, url),
		channel_id: channel.channelId,
		url,
	};
}

/**
 * Reads the channel the model gave: an ID, or a mention as the post writes it.
 *
 * @throws {ToolError} When it is missing or cannot be an ID.
 */
function readChannelId(
	platform: Platform,
	value: unknown,
	words: ReturnType<typeof relayWords>,
): string {
	const raw = typeof value === "string" ? value.trim() : "";
	if (raw === "") {
		throw new ToolError(words.channelMissing);
	}
	const channelId = CHANNEL_MENTION.exec(raw)?.[1] ?? raw;
	if (!isPlatformId(channelId) || !CHANNEL_ID[platform].test(channelId)) {
		throw new ToolError(words.channelInvalid(JSON.stringify(value)));
	}
	return channelId;
}

/**
 * Reads the chat user IDs (or mentions) the model gave as the people to mention, on `requester`'s platform,
 * without repeats; none given means no one.
 */
function readRecipients(
	requester: ChatUser,
	value: unknown,
	words: ReturnType<typeof relayWords>,
): ChatUser[] {
	if (value === undefined || value === null) {
		return [];
	}
	if (!Array.isArray(value)) {
		throw new ToolError(words.recipientInvalid(JSON.stringify(value)));
	}
	const seen = new Set<string>();
	const recipients: ChatUser[] = [];
	for (const raw of value) {
		const userId = mentionedUserId(requester.platform, raw);
		if (!isPlatformId(userId)) {
			throw new ToolError(words.recipientInvalid(JSON.stringify(raw)));
		}
		if (!seen.has(userId)) {
			seen.add(userId);
			recipients.push({ platform: requester.platform, userId });
		}
	}
	if (recipients.length > MAX_RELAY_RECIPIENTS) {
		throw new ToolError(words.tooManyRecipients(MAX_RELAY_RECIPIENTS));
	}
	return recipients;
}
