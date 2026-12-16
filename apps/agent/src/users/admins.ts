import { parsePlatform } from "../chat/platforms";
import type { AccessSettings } from "../settings/store";
import type { ChatUser, Env, Platform } from "../types";
import {
	accessFrom,
	slackProfileIsOfWorkspace,
	slackTeamFrom,
} from "./membership";

const SLACK_API = "https://slack.com/api";
const DISCORD_API = "https://discord.com/api/v10";
const DISCORD_ADMINISTRATOR = 1n << 3n;
const DISCORD_MANAGE_GUILD = 1n << 5n;
// Listing admins reads only this many pages, so that a large workspace or server cannot hold the turn for long.
const SLACK_USERS_PAGES = 20;
const SLACK_USERS_PAGE_SIZE = 200;
const DISCORD_MEMBERS_PAGES = 10;
const DISCORD_MEMBERS_PAGE_SIZE = 1000;

/**
 * Lists the admins of a platform whom a message can mention, such as the ones to ask to bind a channel. It does
 * not throw; admins it cannot get are left out, so an empty list means that none is known.
 */
export type AdminListing = (platform: Platform) => Promise<ChatUser[]>;

/**
 * Tells whether a chat user is an admin of the agent: one who may change what is shared by everyone, such as
 * the channels' bindings and other people's registrations. It does not throw; an answer it cannot get is `false`.
 *
 * `list`, when present, lists the admins it answers `true` for (see {@link AdminListing}). The checks
 * {@link anyAdmin} and {@link rootAdminCheckFor} build have it; a check without it knows no admin to mention.
 */
export type AdminCheck = ((user: ChatUser) => Promise<boolean>) & {
	readonly list?: AdminListing;
};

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
	/** @returns The admins appointed on `platform`, the earliest appointed first. */
	list(platform: Platform): Promise<ChatUser[]>;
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

	async list(platform: Platform): Promise<ChatUser[]> {
		const { results } = await this.#db
			.prepare(
				"SELECT user_id FROM agent_admins WHERE platform = ? ORDER BY created_at, user_id",
			)
			.bind(platform)
			.all<{ user_id: string }>();
		return results.map((row) => ({ platform, userId: row.user_id }));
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
 *   throw: a roster that cannot be read is logged, and then only `root` decides. Its `list` gives the appointed
 *   admins first and then the root admins `root.list` gives, each once; a roster that cannot be read is logged
 *   and left out.
 */
export function anyAdmin(root: AdminCheck, roster: AdminRoster): AdminCheck {
	const check = async (user: ChatUser): Promise<boolean> => {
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
	const list: AdminListing = async (platform) => {
		const [appointed, roots] = await Promise.all([
			roster.list(platform).catch((error: unknown): ChatUser[] => {
				console.error(`could not list the appointed ${platform} admins`, error);
				return [];
			}),
			root.list?.(platform) ?? Promise.resolve([]),
		]);
		const seen = new Set<string>();
		return [...appointed, ...roots].filter((user) => {
			if (seen.has(user.userId)) {
				return false;
			}
			seen.add(user.userId);
			return true;
		});
	};
	return Object.assign(check, { list });
}

/**
 * Builds the {@link AdminCheck} of the root admins: the chat platforms' own admins, who may also appoint and
 * dismiss admins (see {@link AdminRoster}).
 *
 * - Slack: `users.info` with `SLACK_BOT_TOKEN` (scope `users:read`); a workspace admin or owner (`is_admin` or
 *   `is_owner`) who is not deleted and is of the bot's workspace (`slackProfileIsOfWorkspace`) is, so that an
 *   admin of another organization in a Slack Connect channel is not.
 * - Discord: the guild `DISCORD_GUILD_ID` and its member, with `DISCORD_BOT_TOKEN`; the guild's owner, a member
 *   whose roles grant Administrator or Manage Server, and a member with one of the roles in
 *   `AccessSettings.discordAdminRoles` are.
 * - Teams: the user IDs in `TEAMS_ADMINS` (comma-separated) are, as the bot cannot ask Teams who its admins are.
 *
 * When the platform's API fails, answers something unexpected, or its settings are missing, the user is not an
 * admin and the reason is logged. Answers are not cached: only the few tools that change shared settings ask.
 *
 * Its `list` lists the same root admins: on Slack the admins and owners `users.list` gives who are neither deleted
 * nor bots; on Discord the guild's owner and, when the bot may list the guild's members (the Server Members
 * intent), the other members who are admins by the rules above; on Teams `TEAMS_ADMINS`. Only the first pages of
 * a large workspace or server are read. What it cannot get is logged and left out.
 *
 * @param env The deployment's settings named above.
 * @param deps `access` reads the access settings, only for a Discord member, and defaults to D1's (`accessFrom`);
 *   `slackTeam` gives the ID of the bot's Slack workspace and defaults to `slackTeamFrom`; `fetch` defaults to the
 *   global one; tests pass fakes.
 * @returns The check, which the conversation takes as `ConversationDeps.rootAdmins` when none is given.
 * @feature admin, set_access
 */
export function rootAdminCheckFor(
	env: Readonly<Partial<Env>>,
	deps: {
		access?: () => Promise<AccessSettings>;
		slackTeam?: () => Promise<string>;
		fetch?: typeof fetch;
	} = {},
): AdminCheck {
	const access = deps.access ?? accessFrom(env);
	const fetcher = deps.fetch ?? ((input, init) => fetch(input, init));
	const slackTeam = deps.slackTeam ?? slackTeamFrom(env, fetcher);
	const check = async (user: ChatUser): Promise<boolean> => {
		try {
			switch (user.platform) {
				case "slack":
					return await slackAdmin(env, slackTeam, user.userId, fetcher);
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
	const list: AdminListing = async (platform) => {
		try {
			const userIds = await (async () => {
				switch (platform) {
					case "slack":
						return await slackAdmins(env, slackTeam, fetcher);
					case "discord":
						return await discordAdmins(env, access, fetcher);
					case "teams":
						return listOf(env.TEAMS_ADMINS);
				}
			})();
			return userIds.map((userId) => ({ platform, userId }));
		} catch (error) {
			console.error(`could not list the ${platform} admins`, error);
			return [];
		}
	};
	return Object.assign(check, { list });
}

async function slackAdmin(
	env: Readonly<Partial<Env>>,
	slackTeam: () => Promise<string>,
	userId: string,
	fetcher: typeof fetch,
): Promise<boolean> {
	const body = await slackGet(
		env,
		"users.info",
		new URLSearchParams({ user: userId }),
		fetcher,
	);
	const profile = objectOf(body.user);
	if (profile === null) {
		throw new Error("Slack users.info returned no user");
	}
	return slackProfileIsAdmin(profile, await slackTeam());
}

async function slackAdmins(
	env: Readonly<Partial<Env>>,
	slackTeam: () => Promise<string>,
	fetcher: typeof fetch,
): Promise<string[]> {
	const teamId = await slackTeam();
	const admins: string[] = [];
	let cursor = "";
	for (let page = 0; page < SLACK_USERS_PAGES; page++) {
		const params = new URLSearchParams({
			limit: String(SLACK_USERS_PAGE_SIZE),
		});
		if (cursor !== "") {
			params.set("cursor", cursor);
		}
		const body = await slackGet(env, "users.list", params, fetcher);
		if (!Array.isArray(body.members)) {
			throw new Error("Slack users.list returned no members");
		}
		for (const profile of body.members.map(objectOf)) {
			if (
				profile !== null &&
				typeof profile.id === "string" &&
				profile.is_bot !== true &&
				slackProfileIsAdmin(profile, teamId)
			) {
				admins.push(profile.id);
			}
		}
		const next = objectOf(body.response_metadata)?.next_cursor;
		if (typeof next !== "string" || next === "") {
			break;
		}
		cursor = next;
	}
	return admins;
}

function slackProfileIsAdmin(
	profile: Record<string, unknown>,
	teamId: string,
): boolean {
	return (
		profile.deleted !== true &&
		slackProfileIsOfWorkspace(profile, teamId) &&
		(profile.is_admin === true || profile.is_owner === true)
	);
}

async function slackGet(
	env: Readonly<Partial<Env>>,
	method: string,
	params: URLSearchParams,
	fetcher: typeof fetch,
): Promise<Record<string, unknown>> {
	const token = env.SLACK_BOT_TOKEN ?? "";
	if (token === "") {
		throw new Error("SLACK_BOT_TOKEN is not set");
	}
	const response = await fetcher(`${SLACK_API}/${method}?${params}`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Slack ${method} answered HTTP ${response.status}`);
	}
	const body = objectOf(await response.json().catch(() => null));
	if (body?.ok !== true) {
		throw new Error(
			`Slack ${method} failed: ${String(body?.error ?? "unexpected response")}`,
		);
	}
	return body;
}

/**
 * Returns the guild `DISCORD_GUILD_ID` and a reader of the Discord API's paths under it, with the bot's token.
 * The reader returns `null` for a path that is not found.
 */
async function discordGuild(
	env: Readonly<Partial<Env>>,
	fetcher: typeof fetch,
): Promise<{
	guildId: string;
	guildPath: string;
	get: (path: string) => Promise<unknown>;
}> {
	const token = env.DISCORD_BOT_TOKEN ?? "";
	const guildId = env.DISCORD_GUILD_ID?.trim() ?? "";
	if (token === "" || guildId === "") {
		throw new Error("DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set");
	}
	const get = async (path: string): Promise<unknown> => {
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
		const body = await response.json().catch(() => null);
		if (body === null) {
			throw new Error(`Discord ${path} returned no JSON`);
		}
		return body;
	};
	return { guildId, guildPath: `/guilds/${encodeURIComponent(guildId)}`, get };
}

async function discordAdmin(
	env: Readonly<Partial<Env>>,
	access: () => Promise<AccessSettings>,
	userId: string,
	fetcher: typeof fetch,
): Promise<boolean> {
	const { guildId, guildPath, get } = await discordGuild(env, fetcher);
	const [guildBody, memberBody] = await Promise.all([
		get(guildPath),
		get(`${guildPath}/members/${encodeURIComponent(userId)}`),
	]);
	if (guildBody === null) {
		throw new Error(`Discord guild ${guildId} was not found`);
	}
	const guild = objectOf(guildBody);
	if (guild === null) {
		throw new Error(`Discord ${guildPath} returned no object`);
	}
	if (memberBody === null) {
		return false;
	}
	const member = objectOf(memberBody);
	if (member === null) {
		throw new Error("Discord guild member lookup returned no object");
	}
	if (guild.owner_id === userId) {
		return true;
	}
	const memberRoles = stringsOf(member.roles);
	if (memberRoles === null) {
		throw new Error("Discord guild member lookup returned no roles");
	}
	const adminRoles = (await access()).discordAdminRoles;
	return discordRolesAreAdmin(guild, guildId, memberRoles, adminRoles);
}

async function discordAdmins(
	env: Readonly<Partial<Env>>,
	access: () => Promise<AccessSettings>,
	fetcher: typeof fetch,
): Promise<string[]> {
	const { guildId, guildPath, get } = await discordGuild(env, fetcher);
	const guild = objectOf(await get(guildPath));
	if (guild === null) {
		throw new Error(`Discord guild ${guildId} was not found`);
	}
	const admins = typeof guild.owner_id === "string" ? [guild.owner_id] : [];
	// Listing members needs the Server Members intent, which the bot may lack; the owner is known without it.
	let members: Record<string, unknown>[];
	try {
		members = await discordMembers(guildPath, get);
	} catch (error) {
		console.error(
			`could not list the members of Discord guild ${guildId}; mentioning only its owner`,
			error,
		);
		return admins;
	}
	const adminRoles = (await access()).discordAdminRoles;
	for (const member of members) {
		const user = objectOf(member.user);
		const roles = stringsOf(member.roles);
		if (
			user === null ||
			typeof user.id !== "string" ||
			user.bot === true ||
			roles === null ||
			admins.includes(user.id)
		) {
			continue;
		}
		if (discordRolesAreAdmin(guild, guildId, roles, adminRoles)) {
			admins.push(user.id);
		}
	}
	return admins;
}

async function discordMembers(
	guildPath: string,
	get: (path: string) => Promise<unknown>,
): Promise<Record<string, unknown>[]> {
	const members: Record<string, unknown>[] = [];
	let after = "0";
	for (let page = 0; page < DISCORD_MEMBERS_PAGES; page++) {
		const params = new URLSearchParams({
			limit: String(DISCORD_MEMBERS_PAGE_SIZE),
			after,
		});
		const body = await get(`${guildPath}/members?${params}`);
		if (!Array.isArray(body)) {
			throw new Error("Discord guild members list returned no array");
		}
		const pageMembers = body
			.map(objectOf)
			.filter((member): member is Record<string, unknown> => member !== null);
		members.push(...pageMembers);
		const last = objectOf(pageMembers.at(-1)?.user)?.id;
		if (body.length < DISCORD_MEMBERS_PAGE_SIZE || typeof last !== "string") {
			break;
		}
		after = last;
	}
	return members;
}

/**
 * Tells whether a member holding `memberRoles` in `guild` is an admin by role: one of `adminRoles`, or roles that
 * grant Administrator or Manage Server. The guild's owner is told apart by the caller.
 */
function discordRolesAreAdmin(
	guild: Record<string, unknown>,
	guildId: string,
	memberRoles: string[],
	adminRoles: readonly string[],
): boolean {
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
