import { createSlackAdapter } from "@chat-adapter/slack";
import { SlackFileDownloader } from "../files";
import { verifySlackSignature } from "../slack-signature";
import type { ChatPlatform } from "./types";

// Slack's channel IDs and `ts` values never contain a colon.
const THREAD_ID = /^slack:([^:]+):([^:]+)$/;

// Slack sends a mention as <@U012AB3CD> or <@U012AB3CD|name>; the model may pass it on as is.
const MENTION = /^<@([^|>]+)(?:\|[^>]*)?>$/;

// `@name` is how the mention reads when Slack hands over the post's plain text rather than its markup.
const LEADING_MENTION = /^\s*(?:<@[^>\s]+>|@[^\s]+)\s*/;

/**
 * Slack, through the Chat SDK's Slack adapter. Thread IDs are `slack:<channel>:<thread_ts>`.
 *
 * Links go through slack.com/archives, which opens them in the viewer's own workspace, because the workspace's
 * domain is not part of the IDs.
 */
export const slackPlatform: ChatPlatform = {
	name: "slack",
	secrets: ["SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET"],

	createAdapter(env) {
		return createSlackAdapter({
			botToken: env.SLACK_BOT_TOKEN ?? "",
			signingSecret: env.SLACK_SIGNING_SECRET ?? "",
		});
	},

	async verifyWebhook(request, env) {
		// The Chat SDK's Slack adapter checks the signature too, but every Slack request lands on the single
		// `default` Agent; checking before it keeps forged traffic from waking it.
		const verified = await verifySlackSignature({
			secret: env.SLACK_SIGNING_SECRET ?? "",
			timestamp: request.headers.get("X-Slack-Request-Timestamp") ?? undefined,
			signature: request.headers.get("X-Slack-Signature") ?? undefined,
			body: request.body,
		});
		return verified
			? { ok: true }
			: {
					ok: false,
					status: 401,
					error: "missing or invalid X-Slack-Signature",
				};
	},

	parseThreadId(threadId) {
		const match = THREAD_ID.exec(threadId);
		if (match === null) {
			return null;
		}
		const [, channelId, threadTs] = match;
		return {
			channel: { platform: "slack", channelId },
			url: `https://slack.com/archives/${encodeURIComponent(channelId)}/p${threadTs.replace(".", "")}`,
		};
	},

	messageLink(threadId, messageId) {
		const match = THREAD_ID.exec(threadId);
		if (match === null || messageId === "") {
			return null;
		}
		const [, channelId, threadTs] = match;
		// `thread_ts` opens the reply inside its thread.
		const query = new URLSearchParams({ thread_ts: threadTs, cid: channelId });
		return `https://slack.com/archives/${encodeURIComponent(channelId)}/p${messageId.replace(".", "")}?${query}`;
	},

	mention(userId) {
		return `<@${userId}>`;
	},

	mentionedUserId(text) {
		return MENTION.exec(text)?.[1] ?? null;
	},

	stripLeadingMention(text) {
		return text.replace(LEADING_MENTION, "");
	},

	channelThreadId(channelId) {
		// The Slack adapter posts a thread ID whose thread part is empty at the top level of the channel.
		return `slack:${channelId}:`;
	},

	uploadedFiles(sent) {
		const raw = sent.raw as { uploadedFileIds?: string[] } | undefined;
		return (raw?.uploadedFileIds ?? []).map((fileId) => ({ url: "", fileId }));
	},

	fileDownloader(env, locale) {
		return new SlackFileDownloader({
			token: env.SLACK_BOT_TOKEN ?? "",
			locale,
		});
	},
};
