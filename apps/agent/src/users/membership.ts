import type { MembershipCheck } from "../chat/ingress";
import { botTeamId } from "../chat/slack-team";
import { type AccessSettings, settingsStoreFor } from "../settings/store";
import type { ChatUser, Env } from "../types";

const SLACK_API = "https://slack.com/api";
const DISCORD_API = "https://discord.com/api/v10";
const TTL_MS = 5 * 60 * 1000;
// Expired entries are only swept once the cache grows past this, so that a busy isolate's cache stays bounded
// without a sweep on every lookup.
const SWEEP_THRESHOLD = 1000;

/** A cached answer per user, as {@link membershipFor} keeps it. */
export type MembershipCache = Map<
	string,
	{ expiresAt: number; allowed: Promise<boolean> }
>;

// Module-level, because `membershipFor` is called with each request's `env` and a cache per call would never be hit.
const sharedCache: MembershipCache = new Map();

/** An answer the platform's API did not give, so that it is not cached and the next post asks again. */
class MembershipLookupError extends Error {}

/**
 * Builds the check that tells whether a chat user may use the agent, for `ChatIngress`'s `membership`.
 *
 * - Slack: `users.info` with `SLACK_BOT_TOKEN` (scope `users:read`). A deleted user may not, nor one who is not
 *   of the bot's workspace (see {@link slackProfileIsOfWorkspace}), such as someone from another organization in a
 *   Slack Connect channel, whose events arrive with the bot's workspace's `team_id`; a guest (`is_restricted` or
 *   `is_ultra_restricted`) may only when `AccessSettings.slackAllowGuests` is set.
 * - Discord: `GET /guilds/{DISCORD_GUILD_ID}/members/{user}` with `DISCORD_BOT_TOKEN`. Someone who is not a
 *   member of the guild (404) may not, in DMs too; when `AccessSettings.discordAllowedRoles` has roles, only a
 *   member with one of them may.
 * - Teams: everyone may, as the tenant is already checked when an activity is received.
 *
 * When the API fails, answers something unexpected, the platform's settings are missing or the access settings
 * cannot be read, the user may not and the reason is logged. Answers are kept per platform and user for five
 * minutes, shared across calls in the isolate, so a change of the access settings reaches a user within that;
 * failures are not kept.
 *
 * @param deps `access` reads the access settings, only for a guest or a Discord member, and defaults to D1's
 *   (`settingsStoreFor(env)`); `slackTeam` gives the ID of the bot's Slack workspace and defaults to
 *   {@link slackTeamFrom}; `fetch` defaults to the global one and `now` to `Date.now`; tests pass fakes and their
 *   own `cache`.
 * @returns A {@link MembershipCheck}; it does not throw.
 * @feature set_access
 */
export function membershipFor(
	env: Readonly<Partial<Env>>,
	deps: {
		access?: () => Promise<AccessSettings>;
		slackTeam?: () => Promise<string>;
		fetch?: typeof fetch;
		now?: () => number;
		cache?: MembershipCache;
	} = {},
): MembershipCheck {
	const access = deps.access ?? accessFrom(env);
	const fetcher = deps.fetch ?? ((input, init) => fetch(input, init));
	const slackTeam = deps.slackTeam ?? slackTeamFrom(env, fetcher);
	const now = deps.now ?? Date.now;
	const cache = deps.cache ?? sharedCache;
	return async (user) => {
		if (user.platform === "teams") {
			return true;
		}
		const key = `${user.platform}:${user.userId}`;
		const at = now();
		const cached = cache.get(key);
		if (cached !== undefined && cached.expiresAt > at) {
			return cached.allowed.catch(() => false);
		}
		if (cache.size >= SWEEP_THRESHOLD) {
			for (const [entryKey, entry] of cache) {
				if (entry.expiresAt <= at) {
					cache.delete(entryKey);
				}
			}
		}
		const allowed = lookUp(env, access, slackTeam, user, fetcher);
		const entry = { expiresAt: at + TTL_MS, allowed };
		cache.set(key, entry);
		try {
			return await allowed;
		} catch (error) {
			if (cache.get(key) === entry) {
				cache.delete(key);
			}
			console.error(
				`could not check whether ${user.platform} user ${user.userId} may use the agent; refusing them`,
				error,
			);
			return false;
		}
	};
}

/**
 * Asks the platform of `user` whether they may use the agent.
 *
 * @throws {MembershipLookupError} When the platform gives no definite answer or its settings are missing.
 */
async function lookUp(
	env: Readonly<Partial<Env>>,
	access: () => Promise<AccessSettings>,
	slackTeam: () => Promise<string>,
	user: ChatUser,
	fetcher: typeof fetch,
): Promise<boolean> {
	switch (user.platform) {
		case "slack":
			return slackMayUse(env, access, slackTeam, user.userId, fetcher);
		case "discord":
			return discordMayUse(env, access, user.userId, fetcher);
		case "teams":
			return true;
	}
}

async function slackMayUse(
	env: Readonly<Partial<Env>>,
	access: () => Promise<AccessSettings>,
	slackTeam: () => Promise<string>,
	userId: string,
	fetcher: typeof fetch,
): Promise<boolean> {
	const token = env.SLACK_BOT_TOKEN ?? "";
	if (token === "") {
		throw new MembershipLookupError("SLACK_BOT_TOKEN is not set");
	}
	const response = await fetcher(
		`${SLACK_API}/users.info?${new URLSearchParams({ user: userId })}`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw new MembershipLookupError(
			`Slack users.info answered HTTP ${response.status}`,
		);
	}
	const body = objectOf(await response.json().catch(() => null));
	if (body?.ok !== true) {
		if (body?.error === "user_not_found") {
			return false;
		}
		throw new MembershipLookupError(
			`Slack users.info failed: ${String(body?.error ?? "unexpected response")}`,
		);
	}
	const profile = objectOf(body.user);
	if (profile === null) {
		throw new MembershipLookupError("Slack users.info returned no user");
	}
	if (profile.deleted === true) {
		return false;
	}
	if (!slackProfileIsOfWorkspace(profile, await slackTeam())) {
		return false;
	}
	if (profile.is_restricted === true || profile.is_ultra_restricted === true) {
		return (await access()).slackAllowGuests;
	}
	return true;
}

async function discordMayUse(
	env: Readonly<Partial<Env>>,
	access: () => Promise<AccessSettings>,
	userId: string,
	fetcher: typeof fetch,
): Promise<boolean> {
	const token = env.DISCORD_BOT_TOKEN ?? "";
	const guildId = env.DISCORD_GUILD_ID?.trim() ?? "";
	if (token === "" || guildId === "") {
		throw new MembershipLookupError(
			"DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set",
		);
	}
	const response = await fetcher(
		`${DISCORD_API}/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}`,
		{ headers: { Authorization: `Bot ${token}` } },
	);
	if (response.status === 404) {
		await response.body?.cancel();
		return false;
	}
	if (!response.ok) {
		await response.body?.cancel();
		throw new MembershipLookupError(
			`Discord guild member lookup answered HTTP ${response.status}`,
		);
	}
	const member = objectOf(await response.json().catch(() => null));
	const roles = member?.roles;
	if (
		!Array.isArray(roles) ||
		!roles.every((role) => typeof role === "string")
	) {
		throw new MembershipLookupError(
			"Discord guild member lookup returned no roles",
		);
	}
	const allowedRoles = (await access()).discordAllowedRoles;
	return (
		allowedRoles.length === 0 ||
		roles.some((role) => allowedRoles.includes(role))
	);
}

/**
 * Tells whether a Slack user, as `users.info` or `users.list` gives them, is of the workspace `teamId`: their
 * `team_id` is it, or on Enterprise Grid their `enterprise_user.teams` has it. Someone Slack marks `is_stranger`
 * is not, whatever their `team_id`. Used by {@link membershipFor} and `rootAdminCheckFor`, so that someone from
 * another organization in a Slack Connect channel can neither use the agent nor count as its admin.
 */
export function slackProfileIsOfWorkspace(
	profile: Readonly<Record<string, unknown>>,
	teamId: string,
): boolean {
	if (profile.is_stranger === true) {
		return false;
	}
	if (profile.team_id === teamId) {
		return true;
	}
	const teams = objectOf(profile.enterprise_user)?.teams;
	return Array.isArray(teams) && teams.includes(teamId);
}

/**
 * Returns a reader of the ID of the workspace `SLACK_BOT_TOKEN` is installed in (`botTeamId`), as
 * {@link membershipFor} and `rootAdminCheckFor` use when they are not given one.
 *
 * @returns A reader that throws when the token is not set or Slack refuses it, so that the user asked about is
 *   refused.
 */
export function slackTeamFrom(
	env: Readonly<Partial<Env>>,
	fetcher: typeof fetch,
): () => Promise<string> {
	return async () => {
		const token = env.SLACK_BOT_TOKEN ?? "";
		if (token === "") {
			throw new MembershipLookupError("SLACK_BOT_TOKEN is not set");
		}
		return botTeamId(token, fetcher);
	};
}

/**
 * Reads the access settings from the deployment's D1, as {@link membershipFor} and `rootAdminCheckFor` do when
 * they are not given a reader.
 *
 * @returns A reader that throws when `env` has no `DB`, so that the user asked about is refused.
 */
export function accessFrom(
	env: Readonly<Partial<Env>>,
): () => Promise<AccessSettings> {
	return async () => {
		if (env.DB === undefined) {
			throw new Error(
				"the DB binding is missing, so the access settings cannot be read",
			);
		}
		return settingsStoreFor({ DB: env.DB }).access();
	};
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
