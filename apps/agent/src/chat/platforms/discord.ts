import { DiscordInteractionResponseFlag } from "@chat-adapter/discord";
import { OPEN_ACTION, UPLOAD_FIELD } from "../../images/fields";
import { PREVIEW_LOGIN_OPEN_ACTION } from "../../preview/login-card";
import {
	GATEWAY_TOKEN_HEADER,
	verifyDiscordSignature,
	verifyGatewayToken,
} from "../discord-signature";
import { DiscordFileDownloader } from "../files";
import { answerDiscordCommand } from "./discord-commands";
import { discordModalFiles, ModalDiscordAdapter } from "./discord-modal";
import type { ChatPlatform } from "./types";

// `discord:<guild>:<channel>` or `discord:<guild>:<channel>:<thread>`; the guild is `@me` in DMs. Matching only
// digits and `@me` lets the parts go into discord.com links as they are: percent-encoding `@me` breaks DM links.
const THREAD_ID = /^discord:(\d+|@me):(\d+)(?::(\d+))?$/;

// `<@!id>` is the nickname form older clients still send.
const MENTION = /^<@!?(\d+)>$/;

// `@name` is how the mention reads when the post's text reaches the agent as plain text rather than markup.
const LEADING_MENTION = /^\s*(?:<@!?\d+>|@[^\s]+)\s*/;

/**
 * Discord, through the Chat SDK's Discord adapter. Thread IDs are the adapter's: `discord:<guild>:<channel>` at the
 * top level of a channel (`@me` in place of the guild in a DM), and `discord:<guild>:<channel>:<thread>` in the
 * thread the adapter starts from a post that mentions the agent. A thread started from a post has that post's ID, so
 * `<thread>` is also the ID of the thread's first post.
 *
 * Events reach `/webhooks/discord` in two ways: interactions (buttons and modals) from Discord itself, signed with the
 * application's key, and the Gateway's events, which src/agents/discord-gateway.ts forwards with the bot token.
 *
 * Discord has no message shown to one user alone outside of an interaction's reply, so what the agent has for one
 * user goes to their DM (`ChatIngress` falls back to it). Cards are the adapter's: an embed with buttons.
 */
export const discordPlatform: ChatPlatform = {
	name: "discord",
	secrets: [
		"DISCORD_BOT_TOKEN",
		"DISCORD_PUBLIC_KEY",
		"DISCORD_APPLICATION_ID",
	],

	createAdapter(env) {
		return new ModalDiscordAdapter(
			{
				botToken: env.DISCORD_BOT_TOKEN ?? "",
				publicKey: env.DISCORD_PUBLIC_KEY ?? "",
				applicationId: env.DISCORD_APPLICATION_ID ?? "",
				// The request is posted as a message of its own, which a thread can be started from; what answers the
				// command itself is for its user alone.
				interactionFlags: () => DiscordInteractionResponseFlag.Ephemeral,
			},
			{
				actions: [OPEN_ACTION, PREVIEW_LOGIN_OPEN_ACTION],
				files: [UPLOAD_FIELD],
			},
		);
	},

	async verifyWebhook(request, env) {
		// The adapter checks both kinds itself, but every request lands on the single `default` Agent; checking before
		// it keeps forged traffic from waking it.
		const gatewayToken = request.headers.get(GATEWAY_TOKEN_HEADER);
		if (gatewayToken !== null) {
			return (await verifyGatewayToken(
				gatewayToken,
				env.DISCORD_BOT_TOKEN ?? "",
			))
				? { ok: true }
				: {
						ok: false,
						status: 401,
						error: `invalid ${GATEWAY_TOKEN_HEADER}`,
					};
		}
		const verified = await verifyDiscordSignature({
			publicKey: env.DISCORD_PUBLIC_KEY ?? "",
			timestamp: request.headers.get("X-Signature-Timestamp") ?? undefined,
			signature: request.headers.get("X-Signature-Ed25519") ?? undefined,
			body: request.body,
		});
		return verified
			? { ok: true }
			: {
					ok: false,
					status: 401,
					error: "missing or invalid X-Signature-Ed25519",
				};
	},

	parseThreadId(threadId) {
		const match = THREAD_ID.exec(threadId);
		if (match === null) {
			return null;
		}
		const [, guildId, channelId, thread] = match;
		const channelUrl = `https://discord.com/channels/${guildId}/${channelId}`;
		return {
			channel: { platform: "discord", channelId },
			// The thread's first post lies in the parent channel, under the thread's own ID.
			url: thread === undefined ? channelUrl : `${channelUrl}/${thread}`,
		};
	},

	messageLink(threadId, messageId) {
		const match = THREAD_ID.exec(threadId);
		if (match === null || messageId === "") {
			return null;
		}
		const [, guildId, channelId, thread] = match;
		// Replies the agent posts live in the thread, which Discord addresses as a channel of its own.
		return `https://discord.com/channels/${guildId}/${thread ?? channelId}/${encodeURIComponent(messageId)}`;
	},

	mention(userId) {
		return `<@${userId}>`;
	},

	cardLink(label, url) {
		return `[${label}](${url})`;
	},

	mentionedUserId(text) {
		return MENTION.exec(text)?.[1] ?? null;
	},

	stripLeadingMention(text) {
		return text.replace(LEADING_MENTION, "");
	},

	channelThreadId(channelId, env) {
		// The adapter's thread IDs always carry the guild, and the agent serves one server only.
		const guildId = env.DISCORD_GUILD_ID?.trim() ?? "";
		if (guildId === "") {
			throw new Error(
				"DISCORD_GUILD_ID is not set; cannot post at the top level of a Discord channel",
			);
		}
		return `discord:${guildId}:${channelId}`;
	},

	postThreadId(channelId, messageId, env) {
		// A thread started from a post takes that post's ID.
		return `${discordPlatform.channelThreadId(channelId, env)}:${messageId}`;
	},

	commands: {
		place(channelId) {
			const location = discordPlatform.parseThreadId(channelId);
			return location === null
				? null
				: {
						channel: location.channel,
						threadId:
							THREAD_ID.exec(channelId)?.[3] === undefined ? null : channelId,
					};
		},
		answer: answerDiscordCommand,
	},

	uploadedFiles(sent) {
		const raw = sent.raw as { attachments?: { url: string }[] } | undefined;
		return (raw?.attachments ?? []).map(({ url }) => ({
			url,
			messageId: sent.id,
		}));
	},

	modalFiles: discordModalFiles,

	fileDownloader(env, locale) {
		return new DiscordFileDownloader({
			token: env.DISCORD_BOT_TOKEN ?? "",
			locale,
		});
	},
};
