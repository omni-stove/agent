import type { MembershipCheck } from "../chat/ingress";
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
 * - Slack: `users.info` with `SLACK_BOT_TOKEN` (scope `users:read`). A deleted user may not; a guest
 *   (`is_restricted` or `is_ultra_restricted`) may only when `SLACK_ALLOW_GUESTS` is `true`.
 * - Discord: `GET /guilds/{DISCORD_GUILD_ID}/members/{user}` with `DISCORD_BOT_TOKEN`. Someone who is not a
 *   member of the guild (404) may not, in DMs too; when `DISCORD_ALLOWED_ROLES` is set, only a member with one
 *   of those roles may.
 * - Teams: everyone may, as the tenant is already checked when an activity is received.
 *
 * When the API fails, answers something unexpected, or the platform's settings are missing, the user may not and
 * the reason is logged. Answers are kept per platform and user for five minutes, shared across calls in the
 * isolate; failures are not kept.
 *
 * @param deps `fetch` defaults to the global one and `now` to `Date.now`; tests pass fakes and their own `cache`.
 * @returns A {@link MembershipCheck}; it does not throw.
 */
export function membershipFor(
	env: Readonly<Partial<Env>>,
	deps: {
		fetch?: typeof fetch;
		now?: () => number;
		cache?: MembershipCache;
	} = {},
): MembershipCheck {
	const fetcher = deps.fetch ?? ((input, init) => fetch(input, init));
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
		const allowed = lookUp(env, user, fetcher);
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
	user: ChatUser,
	fetcher: typeof fetch,
): Promise<boolean> {
	switch (user.platform) {
		case "slack":
			return slackMayUse(env, user.userId, fetcher);
		case "discord":
			return discordMayUse(env, user.userId, fetcher);
		case "teams":
			return true;
	}
}

async function slackMayUse(
	env: Readonly<Partial<Env>>,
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
	if (profile.is_restricted === true || profile.is_ultra_restricted === true) {
		return env.SLACK_ALLOW_GUESTS?.trim() === "true";
	}
	return true;
}

async function discordMayUse(
	env: Readonly<Partial<Env>>,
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
	const allowedRoles = (env.DISCORD_ALLOWED_ROLES ?? "")
		.split(",")
		.map((role) => role.trim())
		.filter((role) => role !== "");
	return (
		allowedRoles.length === 0 ||
		roles.some((role) => allowedRoles.includes(role))
	);
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
