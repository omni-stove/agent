import type { ChatChannel } from "../channels/resolver";
import type { Env } from "../types";

const SLACK_API = "https://slack.com/api";
const DISCORD_API = "https://discord.com/api/v10";

// https://discord.com/developers/docs/resources/channel#channel-object-channel-types
const DISCORD_GUILD_TEXT = 0;
const DISCORD_DM = 1;
const DISCORD_GROUP_DM = 3;
const DISCORD_GUILD_ANNOUNCEMENT = 5;
const DISCORD_PRIVATE_THREAD = 12;
// https://discord.com/developers/docs/topics/permissions#permissions-bitwise-permission-flags
const DISCORD_ADMINISTRATOR = 1n << 3n;
const DISCORD_VIEW_CHANNEL = 1n << 10n;

/**
 * Why a channel cannot be delivered to: `private` (a private channel, or a Discord channel `@everyone` cannot see),
 * `direct` (a DM or group DM), `outside` (another workspace or server, or a Slack channel shared with another
 * organization), `archived`, or `unknown` (it is not found, the platform did not answer, or whether it is public
 * cannot be told on the platform).
 */
export type RelayRefusal =
	| "private"
	| "direct"
	| "outside"
	| "archived"
	| "unknown";

/** Whether a channel can be delivered to, as {@link RelayChannelCheck} answers. */
export type RelayChannelVerdict =
	| { ok: true }
	| { ok: false; reason: RelayRefusal };

/**
 * Tells whether `channel` is a public channel of the workspace or server the agent (and so whoever asks through
 * it) is in, that `reminder`'s `send` may post to. It does not throw: what it cannot tell is `unknown`.
 */
export type RelayChannelCheck = (
	channel: ChatChannel,
) => Promise<RelayChannelVerdict>;

/**
 * Builds the {@link RelayChannelCheck} over the platforms' APIs with the Worker's secrets.
 *
 * - Slack: `conversations.info` with `SLACK_BOT_TOKEN` (scopes `channels:read`, `groups:read`, `im:read`,
 *   `mpim:read`). The bot token belongs to one workspace, so a channel it cannot find is `unknown`; one shared
 *   with another organization (`is_ext_shared`) is `outside`, as its members outside the company would read the
 *   post.
 * - Discord: `GET /channels/{id}` and `GET /guilds/{DISCORD_GUILD_ID}/roles` with `DISCORD_BOT_TOKEN`. Only a text
 *   or announcement channel of the guild that `@everyone` can see (the role's permissions, then the channel's
 *   overwrite for it) is public.
 * - Teams: always `unknown`, as the agent cannot read whether a Teams channel is private.
 *
 * Failures are logged and answered `unknown`, so that nothing is delivered where it was not checked.
 *
 * @param deps `fetch` defaults to the global one; tests pass a fake.
 * @feature reminder
 */
export function relayChannelCheckFor(
	env: Readonly<Partial<Env>>,
	deps: { fetch?: typeof fetch } = {},
): RelayChannelCheck {
	const fetcher = deps.fetch ?? ((input, init) => fetch(input, init));
	return async (channel) => {
		try {
			switch (channel.platform) {
				case "slack":
					return await slackVerdict(env, channel.channelId, fetcher);
				case "discord":
					return await discordVerdict(env, channel.channelId, fetcher);
				case "teams":
					return { ok: false, reason: "unknown" };
			}
		} catch (error) {
			console.error(
				`could not check whether ${channel.platform} channel ${channel.channelId} is public; not delivering to it`,
				error,
			);
			return { ok: false, reason: "unknown" };
		}
	};
}

async function slackVerdict(
	env: Readonly<Partial<Env>>,
	channelId: string,
	fetcher: typeof fetch,
): Promise<RelayChannelVerdict> {
	const token = env.SLACK_BOT_TOKEN?.trim() ?? "";
	if (token === "") {
		throw new Error("SLACK_BOT_TOKEN is not set");
	}
	const response = await fetcher(
		`${SLACK_API}/conversations.info?${new URLSearchParams({ channel: channelId })}`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(
			`Slack conversations.info answered HTTP ${response.status}`,
		);
	}
	const body = objectOf(await response.json().catch(() => null));
	if (body?.ok !== true) {
		if (body?.error === "channel_not_found") {
			return { ok: false, reason: "unknown" };
		}
		throw new Error(
			`Slack conversations.info failed: ${String(body?.error ?? "unexpected response")}`,
		);
	}
	const info = objectOf(body.channel);
	if (info === null) {
		throw new Error("Slack conversations.info returned no channel");
	}
	if (info.is_im === true || info.is_mpim === true) {
		return { ok: false, reason: "direct" };
	}
	if (info.is_private === true || info.is_group === true) {
		return { ok: false, reason: "private" };
	}
	if (info.is_ext_shared === true) {
		return { ok: false, reason: "outside" };
	}
	if (info.is_archived === true) {
		return { ok: false, reason: "archived" };
	}
	if (info.is_channel !== true) {
		return { ok: false, reason: "unknown" };
	}
	return { ok: true };
}

async function discordVerdict(
	env: Readonly<Partial<Env>>,
	channelId: string,
	fetcher: typeof fetch,
): Promise<RelayChannelVerdict> {
	const token = env.DISCORD_BOT_TOKEN?.trim() ?? "";
	const guildId = env.DISCORD_GUILD_ID?.trim() ?? "";
	if (token === "" || guildId === "") {
		throw new Error("DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set");
	}
	const headers = { Authorization: `Bot ${token}` };
	const response = await fetcher(
		`${DISCORD_API}/channels/${encodeURIComponent(channelId)}`,
		{ headers },
	);
	// The bot is refused (403) a channel it cannot see, which is then not one everyone can see either.
	if (response.status === 404 || response.status === 403) {
		await response.body?.cancel();
		return { ok: false, reason: "unknown" };
	}
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Discord channel lookup answered HTTP ${response.status}`);
	}
	const info = objectOf(await response.json().catch(() => null));
	if (info === null) {
		throw new Error("Discord channel lookup returned no channel");
	}
	if (info.type === DISCORD_DM || info.type === DISCORD_GROUP_DM) {
		return { ok: false, reason: "direct" };
	}
	if (info.guild_id !== guildId) {
		return { ok: false, reason: "outside" };
	}
	if (info.type === DISCORD_PRIVATE_THREAD) {
		return { ok: false, reason: "private" };
	}
	if (
		info.type !== DISCORD_GUILD_TEXT &&
		info.type !== DISCORD_GUILD_ANNOUNCEMENT
	) {
		return { ok: false, reason: "unknown" };
	}
	const everyone = await discordEveryonePermissions(guildId, headers, fetcher);
	return everyoneCanView(everyone, info, guildId)
		? { ok: true }
		: { ok: false, reason: "private" };
}

/**
 * Tells whether `@everyone` of the guild can see a Discord channel: its guild-wide permissions, then the channel's
 * overwrite for the role.
 *
 * @param everyone The guild-wide permissions of `@everyone` ({@link discordEveryonePermissions}).
 * @param channel A channel object as Discord's API returns it.
 * @param guildId The guild's ID, which is also the ID of its `@everyone` role.
 */
export function everyoneCanView(
	everyone: bigint,
	channel: Record<string, unknown>,
	guildId: string,
): boolean {
	if ((everyone & DISCORD_ADMINISTRATOR) !== 0n) {
		return true;
	}
	const overwrite = entryWithId(channel.permission_overwrites, guildId);
	const deny = permissionBits(overwrite?.deny);
	const allow = permissionBits(overwrite?.allow);
	return (((everyone & ~deny) | allow) & DISCORD_VIEW_CHANNEL) !== 0n;
}

/**
 * Returns the guild-wide permissions of `@everyone`, whose role ID is the guild's ID.
 *
 * @param headers The headers of the request, which carry the bot token.
 * @throws {Error} If Discord does not answer with the role.
 */
export async function discordEveryonePermissions(
	guildId: string,
	headers: Record<string, string>,
	fetcher: typeof fetch,
): Promise<bigint> {
	const response = await fetcher(
		`${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/roles`,
		{ headers },
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Discord roles lookup answered HTTP ${response.status}`);
	}
	const roles: unknown = await response.json().catch(() => null);
	const everyone = entryWithId(roles, guildId);
	if (everyone === null) {
		throw new Error("Discord roles lookup returned no @everyone role");
	}
	return permissionBits(everyone.permissions);
}

/** Returns the object of the array `list` whose `id` is `id`, or `null`. */
function entryWithId(
	list: unknown,
	id: string,
): Record<string, unknown> | null {
	if (!Array.isArray(list)) {
		return null;
	}
	for (const each of list) {
		const entry = objectOf(each);
		if (entry?.id === id) {
			return entry;
		}
	}
	return null;
}

/** Reads Discord's permission bit set, a decimal string; anything else is no permission. */
function permissionBits(value: unknown): bigint {
	return typeof value === "string" && /^\d+$/.test(value) ? BigInt(value) : 0n;
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
