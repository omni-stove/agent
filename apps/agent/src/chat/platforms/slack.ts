import {
	NEW_TEMPLATE_ACTION,
	SUGGEST_PROMPT_ACTION,
	UPLOAD_FIELD,
	UPLOAD_ROLE_FIELD,
} from "../../images/fields";
import { SURVEY_CHOICES_FIELD } from "../../surveys/fields";
import type { ThreadFile } from "../../types";
import { SlackFileDownloader } from "../files";
import { verifySlackSignature } from "../slack-signature";
import { FileInputSlackAdapter } from "./slack-file-input";
import type { ChatPlatform } from "./types";

// Slack's channel IDs and `ts` values never contain a colon.
const THREAD_ID = /^slack:([^:]+):([^:]+)$/;

// A DM's ID starts with D. The agent is not sent the posts there, so a conversation could not go on.
const COMMAND_CHANNEL = /^slack:([CG][^:]*)$/;

const RESPONSE_URL = "https://hooks.slack.com/";

// Slack sends a mention as <@U012AB3CD> or <@U012AB3CD|name>; the model may pass it on as is.
const MENTION = /^<@([^|>]+)(?:\|[^>]*)?>$/;

// `@name` is how the mention reads when Slack hands over the post's plain text rather than its markup.
const LEADING_MENTION = /^\s*(?:<@[^>\s]+>|@[^\s]+)\s*/;

/** The part of a Slack payload from a modal that what is entered in it, files included, is in. */
interface SlackViewSubmission {
	view?: {
		state?: {
			values?: Record<
				string,
				Record<
					string,
					{
						value?: string | null;
						selected_option?: { value: string } | null;
						files?: {
							id: string;
							name?: string;
							mimetype?: string;
							size?: number;
							url_private?: string;
						}[];
					}
				>
			>;
		};
	};
}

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
		return new FileInputSlackAdapter(
			{
				botToken: env.SLACK_BOT_TOKEN ?? "",
				signingSecret: env.SLACK_SIGNING_SECRET ?? "",
			},
			{
				files: [UPLOAD_FIELD],
				with: [UPLOAD_ROLE_FIELD],
				multiple: [SURVEY_CHOICES_FIELD],
				buttons: [NEW_TEMPLATE_ACTION, SUGGEST_PROMPT_ACTION],
			},
		);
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

	cardLink(label, url) {
		return `<${url}|${label}>`;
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

	postThreadId(channelId, messageId) {
		// A reply's `thread_ts` is the `ts` of the post it replies to.
		return `slack:${channelId}:${messageId}`;
	},

	commands: {
		place(channelId) {
			const match = COMMAND_CHANNEL.exec(channelId);
			return match === null
				? null
				: {
						channel: { platform: "slack", channelId: match[1] },
						threadId: null,
					};
		},
		receipt(raw) {
			const { response_url } = raw as { response_url?: unknown };
			return { response_url };
		},
		async answer(raw, text) {
			if (text === null) {
				return;
			}
			// Unlike `chat.postEphemeral`, the command's own URL also works in a channel the agent is not in.
			const url = (raw as { response_url?: unknown } | null | undefined)
				?.response_url;
			if (typeof url !== "string" || !url.startsWith(RESPONSE_URL)) {
				throw new Error("the slash command carries no Slack response_url");
			}
			const response = await fetch(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ response_type: "ephemeral", text }),
			});
			await response.body?.cancel();
			if (!response.ok) {
				throw new Error(
					`Slack refused the answer to a slash command: ${response.status}`,
				);
			}
		},
	},

	uploadedFiles(sent) {
		const raw = sent.raw as { uploadedFileIds?: string[] } | undefined;
		return (raw?.uploadedFileIds ?? []).map((fileId) => ({ url: "", fileId }));
	},

	modalFiles(raw, fieldId) {
		const files = (raw as SlackViewSubmission | undefined)?.view?.state
			?.values?.[fieldId]?.[fieldId]?.files;
		return (files ?? []).map(
			({ id, name, mimetype, size, url_private }): ThreadFile => ({
				name: name?.trim() || "file",
				mimeType: mimetype ?? null,
				size: size ?? null,
				...(url_private ? { url: url_private } : { url: "", fileId: id }),
			}),
		);
	},

	modalValues(raw) {
		const blocks = (raw as SlackViewSubmission | undefined)?.view?.state
			?.values;
		return Object.fromEntries(
			Object.values(blocks ?? {}).flatMap((inputs) =>
				Object.entries(inputs).map(([id, input]) => [
					id,
					input.value ?? input.selected_option?.value ?? "",
				]),
			),
		);
	},

	fileDownloader(env, locale) {
		return new SlackFileDownloader({
			token: env.SLACK_BOT_TOKEN ?? "",
			locale,
		});
	},
};
