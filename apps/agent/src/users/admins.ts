import { parsePlatform } from "../chat/platforms";
import type { AccessSettings } from "../settings/store";
import type { ChatUser, Env } from "../types";
import { accessFrom } from "./membership";

const SLACK_API = "https://slack.com/api";
const DISCORD_API = "https://discord.com/api/v10";
const DISCORD_ADMINISTRATOR = 1n << 3n;
const DISCORD_MANAGE_GUILD = 1n << 5n;

/**
 * Tells whether a chat user is an admin of the agent: one who may change what is shared by everyone, such as
 * the channels' bindings and other people's registrations. It does not throw; an answer it cannot get is `false`.
 */
export type AdminCheck = (user: ChatUser) => Promise<boolean>;

/** An admin appointed in chat, as {@link AdminRoster} keeps them. */
export interface AppointedAdmin extends ChatUser {
	grantedBy: ChatUser;
	/** Unix epoch milliseconds. */
	createdAt: number;
}

/**
 * The admins appointed in chat by a root admin (see {@link rootAdminCheckFor}), who may change the shared settings
 * but not appoint or dismiss admins. Get the deployment's with {@link adminRosterFor}.
 */
export interface AdminRoster {
	/** @returns The appointment of `user`, or `null` if they were not appointed. */
	find(user: ChatUser): Promise<AppointedAdmin | null>;
	/** Appoints `user`, by `grantedBy`. @returns `false` if they were already appointed, left as they were. */
	grant(input: { user: ChatUser; grantedBy: ChatUser }): Promise<boolean>;
	/** Dismisses `user`. @returns `false` if they were not appointed. */
	revoke(user: ChatUser): Promise<boolean>;
}

interface AgentAdminRow {
	platform: string;
	user_id: string;
	granted_by_platform: string;
	granted_by_user_id: string;
	created_at: number;
}

/**
 * {@link AdminRoster} over D1's `agent_admins`. Get the deployment's with {@link adminRosterFor}; construct one
 * directly only in tests.
 */
export class D1AdminRoster implements AdminRoster {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param options `now` (Unix epoch milliseconds) defaults to `Date.now`. */
	constructor(options: { db: D1Database; now?: () => number }) {
		this.#db = options.db;
		this.#now = options.now ?? Date.now;
	}

	async find(user: ChatUser): Promise<AppointedAdmin | null> {
		const row = await this.#db
			.prepare(
				"SELECT platform, user_id, granted_by_platform, granted_by_user_id, created_at FROM agent_admins WHERE platform = ? AND user_id = ?",
			)
			.bind(user.platform, user.userId)
			.first<AgentAdminRow>();
		if (row === null) {
			return null;
		}
		const grantedByPlatform = parsePlatform(row.granted_by_platform);
		if (grantedByPlatform === null) {
			throw new Error(
				`agent_admins refers to unknown platform ${row.granted_by_platform}`,
			);
		}
		return {
			platform: user.platform,
			userId: row.user_id,
			grantedBy: {
				platform: grantedByPlatform,
				userId: row.granted_by_user_id,
			},
			createdAt: row.created_at,
		};
	}

	async grant(input: {
		user: ChatUser;
		grantedBy: ChatUser;
	}): Promise<boolean> {
		const result = await this.#db
			.prepare(
				`INSERT INTO agent_admins (platform, user_id, granted_by_platform, granted_by_user_id, created_at)
				VALUES (?, ?, ?, ?, ?) ON CONFLICT (platform, user_id) DO NOTHING`,
			)
			.bind(
				input.user.platform,
				input.user.userId,
				input.grantedBy.platform,
				input.grantedBy.userId,
				this.#now(),
			)
			.run();
		return result.meta.changes > 0;
	}

	async revoke(user: ChatUser): Promise<boolean> {
		const result = await this.#db
			.prepare("DELETE FROM agent_admins WHERE platform = ? AND user_id = ?")
			.bind(user.platform, user.userId)
			.run();
		return result.meta.changes > 0;
	}
}

/** Returns the {@link D1AdminRoster} over the Worker's D1 database. */
export function adminRosterFor(env: Pick<Env, "DB">): AdminRoster {
	return new D1AdminRoster({ db: env.DB });
}

/**
 * Builds the {@link AdminCheck} of everyone who may change the shared settings: the appointed admins in `roster`
 * and the root admins `root` tells. The roster is asked first, as it needs no call to the platform.
 *
 * @returns The check, which the conversation builds when `ConversationDeps.admins` is not given. It does not
 *   throw: a roster that cannot be read is logged, and then only `root` decides.
 */
export function anyAdmin(root: AdminCheck, roster: AdminRoster): AdminCheck {
	return async (user) => {
		try {
			if ((await roster.find(user)) !== null) {
				return true;
			}
		} catch (error) {
			console.error(
				`could not read whether ${user.platform} user ${user.userId} was appointed an admin`,
				error,
			);
		}
		return root(user);
	};
}

/**
 * Builds the {@link AdminCheck} of the root admins: the chat platforms' own admins, who may also appoint and
 * dismiss admins (see {@link AdminRoster}).
 *
 * - Slack: `users.info` with `SLACK_BOT_TOKEN` (scope `users:read`); a workspace admin or owner (`is_admin` or
 *   `is_owner`) who is not deleted is.
 * - Discord: the guild `DISCORD_GUILD_ID` and its member, with `DISCORD_BOT_TOKEN`; the guild's owner, a member
 *   whose roles grant Administrator or Manage Server, and a member with one of the roles in
 *   `AccessSettings.discordAdminRoles` are.
 * - Teams: the user IDs in `TEAMS_ADMINS` (comma-separated) are, as the bot cannot ask Teams who its admins are.
 *
 * When the platform's API fails, answers something unexpected, or its settings are missing, the user is not an
 * admin and the reason is logged. Answers are not cached: only the few tools that change shared settings ask.
 *
 * @param env The deployment's settings named above.
 * @param deps `access` reads the access settings, only for a Discord member, and defaults to D1's (`accessFrom`);
 *   `fetch` defaults to the global one; tests pass fakes.
 * @returns The check, which the conversation takes as `ConversationDeps.rootAdmins` when none is given.
 */
export function rootAdminCheckFor(
	env: Readonly<Partial<Env>>,
	deps: { access?: () => Promise<AccessSettings>; fetch?: typeof fetch } = {},
): AdminCheck {
	const access = deps.access ?? accessFrom(env);
	const fetcher = deps.fetch ?? ((input, init) => fetch(input, init));
	return async (user) => {
		try {
			switch (user.platform) {
				case "slack":
					return await slackAdmin(env, user.userId, fetcher);
				case "discord":
					return await discordAdmin(env, access, user.userId, fetcher);
				case "teams":
					return listOf(env.TEAMS_ADMINS).includes(user.userId);
			}
		} catch (error) {
			console.error(
				`could not check whether ${user.platform} user ${user.userId} is an admin; treating them as not one`,
				error,
			);
			return false;
		}
	};
}

async function slackAdmin(
	env: Readonly<Partial<Env>>,
	userId: string,
	fetcher: typeof fetch,
): Promise<boolean> {
	const token = env.SLACK_BOT_TOKEN ?? "";
	if (token === "") {
		throw new Error("SLACK_BOT_TOKEN is not set");
	}
	const response = await fetcher(
		`${SLACK_API}/users.info?${new URLSearchParams({ user: userId })}`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Slack users.info answered HTTP ${response.status}`);
	}
	const body = objectOf(await response.json().catch(() => null));
	if (body?.ok !== true) {
		throw new Error(
			`Slack users.info failed: ${String(body?.error ?? "unexpected response")}`,
		);
	}
	const profile = objectOf(body.user);
	if (profile === null) {
		throw new Error("Slack users.info returned no user");
	}
	return (
		profile.deleted !== true &&
		(profile.is_admin === true || profile.is_owner === true)
	);
}

async function discordAdmin(
	env: Readonly<Partial<Env>>,
	access: () => Promise<AccessSettings>,
	userId: string,
	fetcher: typeof fetch,
): Promise<boolean> {
	const token = env.DISCORD_BOT_TOKEN ?? "";
	const guildId = env.DISCORD_GUILD_ID?.trim() ?? "";
	if (token === "" || guildId === "") {
		throw new Error("DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set");
	}
	const get = async (path: string): Promise<Record<string, unknown> | null> => {
		const response = await fetcher(`${DISCORD_API}${path}`, {
			headers: { Authorization: `Bot ${token}` },
		});
		if (response.status === 404) {
			await response.body?.cancel();
			return null;
		}
		if (!response.ok) {
			await response.body?.cancel();
			throw new Error(`Discord ${path} answered HTTP ${response.status}`);
		}
		const body = objectOf(await response.json().catch(() => null));
		if (body === null) {
			throw new Error(`Discord ${path} returned no object`);
		}
		return body;
	};
	const guildPath = `/guilds/${encodeURIComponent(guildId)}`;
	const [guild, member] = await Promise.all([
		get(guildPath),
		get(`${guildPath}/members/${encodeURIComponent(userId)}`),
	]);
	if (guild === null) {
		throw new Error(`Discord guild ${guildId} was not found`);
	}
	if (member === null) {
		return false;
	}
	if (guild.owner_id === userId) {
		return true;
	}
	const memberRoles = stringsOf(member.roles);
	if (memberRoles === null) {
		throw new Error("Discord guild member lookup returned no roles");
	}
	const adminRoles = (await access()).discordAdminRoles;
	if (memberRoles.some((role) => adminRoles.includes(role))) {
		return true;
	}
	if (!Array.isArray(guild.roles)) {
		throw new Error("Discord guild lookup returned no roles");
	}
	// The guild's @everyone role has the guild's ID and applies to every member without being listed on them.
	const held = new Set([...memberRoles, guildId]);
	let permissions = 0n;
	for (const role of guild.roles.map(objectOf)) {
		if (
			role !== null &&
			typeof role.id === "string" &&
			held.has(role.id) &&
			typeof role.permissions === "string" &&
			/^\d+$/.test(role.permissions)
		) {
			permissions |= BigInt(role.permissions);
		}
	}
	return (permissions & (DISCORD_ADMINISTRATOR | DISCORD_MANAGE_GUILD)) !== 0n;
}

function listOf(value: string | undefined): string[] {
	return (value ?? "")
		.split(",")
		.map((item) => item.trim())
		.filter((item) => item !== "");
}

function stringsOf(value: unknown): string[] | null {
	return Array.isArray(value) && value.every((item) => typeof item === "string")
		? value
		: null;
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
