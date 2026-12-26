import type { Env } from "../types";
import {
	accessFrom,
	slackProfileIsOfWorkspace,
	slackTeamFrom,
} from "../users/membership";
import { readSlackUsers } from "../users/slack-users";
import { type NameEntry, type Ranked, rankByName } from "./names";

const SLACK_API = "https://slack.com/api";
const CACHE_TTL_MS = 10 * 60 * 1000;
// Expired lists are swept only once the cache grows past this, so that a lookup does not walk the cache each time.
const SWEEP_THRESHOLD = 50;
/** How many candidates a lookup returns at most, so that no lookup gives out the workspace's whole roster. */
export const MAX_CANDIDATES = 5;
const MAX_QUERIES = 10;
const MAX_QUERY_LENGTH = 100;
// Each page is a subrequest of the Worker's limited budget, so a list longer than this is cut and reported as cut.
const USERS_PAGES = 25;
const CHANNELS_PAGES = 25;
const CHANNELS_PAGE_SIZE = 200;
const CHANNEL_MEMBERS_PAGES = 10;
const CHANNEL_MEMBERS_PAGE_SIZE = 1000;
const SCOPE_OF: Readonly<Record<string, string>> = {
	"users.list": "users:read",
	"usergroups.list": "usergroups:read",
	"conversations.list": "channels:read",
	"conversations.members": "channels:read",
};

const USER_MENTION = /^<@([UW][A-Z0-9]+)(?:\|[^>]*)?>$/;
const USER_ID = /^[UW][A-Z0-9]{7,}$/;
const GROUP_MENTION = /^<!subteam\^(S[A-Z0-9]+)(?:\|[^>]*)?>$/;
const GROUP_ID = /^S[A-Z0-9]{7,}$/;
const CHANNEL_MENTION = /^<#(C[A-Z0-9]+)(?:\|[^>]*)?>$/;
const CHANNEL_ID = /^C[A-Z0-9]{7,}$/;

/**
 * A name as a person wrote it, with the other spellings the model gave for it, such as `tanaka` for 「田中」. Any
 * of them may instead be a Slack mention (`<@U…>`, `<!subteam^S…>`, `<#C…>`) or a bare ID.
 */
export interface NameQuery {
	name: string;
	aliases?: readonly string[];
}

/** Why a list could not be read. */
export type UnreadableReason =
	| { kind: "missing_scope"; scope: string }
	| { kind: "rate_limited"; retryAfterSeconds: number | null }
	| { kind: "not_configured" }
	| { kind: "failed"; error: string };

/**
 * What a lookup found.
 *
 * - `found`: exactly one matched the name exactly or was named by its ID.
 * - `candidates`: several matched exactly, or only partly matched, even if one did; `more` tells that there were
 *   more than {@link MAX_CANDIDATES}.
 * - `not_found`: none matched; `near` has the ones whose names are close in spelling.
 * - `unreadable`: Slack's list could not be read, for `reason`.
 *
 * `truncated` tells that Slack's list was longer than what was read, so the one meant may be among the rest:
 * a `not_found` with it is not a definite answer.
 */
export type Lookup<Found, Candidate = Found> =
	| { status: "found"; found: Found }
	| {
			status: "candidates";
			candidates: Candidate[];
			more: boolean;
			truncated: boolean;
	  }
	| { status: "not_found"; near: Candidate[]; truncated: boolean }
	| { status: "unreadable"; reason: UnreadableReason };

/** A Slack user, with what tells apart people of the same name. */
export interface SlackPerson {
	userId: string;
	displayName: string | null;
	realName: string | null;
	/** The `name` Slack keeps for the user, which mentions once used. */
	username: string;
	/** The title on their profile, such as their role or team. */
	title: string | null;
	guest: boolean;
}

/**
 * Who of a group or a channel may be asked: the members who are neither deactivated, bots nor of another
 * organization, and not guests unless `AccessSettings.slackAllowGuests` is set.
 */
export interface SlackMembers {
	/** The members' user IDs. */
	members: string[];
	/** `true` when a member was left out by the rules above, so that mentioning the group or channel would also reach them. */
	excludedMembers: boolean;
	/** `true` when some members could not be read or checked, as a list was cut; mentioning the whole is not safe either. */
	membersIncomplete: boolean;
}

/** A Slack user group (`@design`) that is not disabled. */
export interface SlackGroup extends SlackMembers {
	groupId: string;
	name: string;
	handle: string;
	description: string | null;
}

/** A public Slack channel that is not archived. */
export interface SlackChannel {
	channelId: string;
	name: string;
	purpose: string | null;
}

/** Lists read from Slack, kept by {@link SlackPeople} per token and method. */
export type SlackListCache = Map<
	string,
	{ expiresAt: number; value: Promise<unknown> }
>;

// Module-level, because a `SlackPeople` is built per request and a cache per instance would never be hit.
const sharedCache: SlackListCache = new Map();

class SlackReadError extends Error {
	readonly reason: UnreadableReason;

	constructor(reason: UnreadableReason) {
		super(`Slack could not be read: ${reason.kind}`);
		this.reason = reason;
	}
}

interface UsersList {
	byId: Map<string, Record<string, unknown>>;
	truncated: boolean;
}

interface ChannelsList {
	channels: Record<string, unknown>[];
	truncated: boolean;
}

interface IdsList {
	members: string[];
	truncated: boolean;
}

type Screen = (profile: Record<string, unknown>) => boolean;

/**
 * Looks up Slack user groups, people and channels from the names people write, for the features that address
 * people by name (such as asking a group a question). It reads only Slack: the lists are kept in memory for ten
 * minutes per isolate and never written to D1. It hands out at most {@link MAX_CANDIDATES} candidates per lookup
 * and the members of the one group or channel found, never the whole roster.
 *
 * Names are compared after `normalizeName`; an exact match wins over partial ones, and a partial match is only a
 * candidate even when it is the only one. Deactivated users, bots and people of another organization
 * (`slackProfileIsOfWorkspace`) are never returned, nor guests unless `allowGuests` says so; the members of
 * groups and channels are screened the same way.
 *
 * Needs `users:read` (`users.list`), `usergroups:read` (`usergroups.list`) for groups and `channels:read`
 * (`conversations.list`, `conversations.members`) for channels; a missing scope makes only the lookups that need
 * it `unreadable`. It does not throw.
 */
export class SlackPeople {
	readonly #token: string;
	readonly #slackTeam: () => Promise<string>;
	readonly #allowGuests: () => Promise<boolean>;
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	readonly #cache: SlackListCache;

	/**
	 * @param deps `botToken` is the bot's token, `""` when not set; `slackTeam` gives the ID of the bot's
	 *   workspace; `allowGuests` reads `AccessSettings.slackAllowGuests`, and guests are left out when it throws.
	 *   `fetch` defaults to the global one, `now` to `Date.now` and `cache` to one shared in the isolate; tests
	 *   pass fakes.
	 */
	constructor(deps: {
		botToken: string;
		slackTeam: () => Promise<string>;
		allowGuests: () => Promise<boolean>;
		fetch?: typeof fetch;
		now?: () => number;
		cache?: SlackListCache;
	}) {
		this.#token = deps.botToken;
		this.#slackTeam = deps.slackTeam;
		this.#allowGuests = deps.allowGuests;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#now = deps.now ?? Date.now;
		this.#cache = deps.cache ?? sharedCache;
	}

	/** Looks up a person by their display name, full name or username, or by a mention or ID. */
	async findPerson(query: NameQuery): Promise<Lookup<SlackPerson>> {
		try {
			const [users, screen] = await Promise.all([
				this.#users(),
				this.#screen(),
			]);
			const entries: NameEntry<SlackPerson>[] = [];
			for (const [userId, profile] of users.byId) {
				if (!screen(profile)) {
					continue;
				}
				const fields = objectOf(profile.profile) ?? {};
				entries.push({
					item: personOf(userId, profile),
					id: userId,
					names: [
						stringOf(fields.display_name),
						stringOf(fields.display_name_normalized),
						stringOf(fields.real_name) ?? stringOf(profile.real_name),
						stringOf(fields.real_name_normalized),
						stringOf(profile.name),
					],
				});
			}
			return lookupOf(
				rankByName(queriesOf(query), entries, userIdIn),
				users.truncated,
			);
		} catch (error) {
			return unreadable(error);
		}
	}

	/**
	 * Looks up a user group that is not disabled by its name or handle, a word of its description, or a mention or
	 * ID, with its members.
	 */
	async findGroup(query: NameQuery): Promise<Lookup<SlackGroup>> {
		try {
			const [groups, users, screen] = await Promise.all([
				this.#groups(),
				this.#users(),
				this.#screen(),
			]);
			const entries = groups.flatMap((group) =>
				groupEntry(group, users, screen),
			);
			return lookupOf(rankByName(queriesOf(query), entries, groupIdIn), false);
		} catch (error) {
			return unreadable(error);
		}
	}

	/**
	 * Looks up a public channel that is not archived by its name, or a mention or ID, with its members; also tells
	 * who is in the channel a message is to be posted to. A private channel is never found.
	 */
	async findChannel(
		query: NameQuery,
	): Promise<Lookup<SlackChannel & SlackMembers, SlackChannel>> {
		try {
			const channels = await this.#channels();
			const lookup = lookupOf(
				rankByName(
					queriesOf(query),
					channels.channels.flatMap(channelEntry),
					channelIdIn,
				),
				channels.truncated,
			);
			if (lookup.status !== "found") {
				return lookup;
			}
			const channel = lookup.found;
			const [ids, users, screen] = await Promise.all([
				this.#channelMembers(channel.channelId),
				this.#users(),
				this.#screen(),
			]);
			return {
				status: "found",
				found: {
					...channel,
					...membersOf(ids.members, users, screen, ids.truncated),
				},
			};
		} catch (error) {
			return unreadable(error);
		}
	}

	/**
	 * Looks up a public channel that is not archived by its name, or a mention or ID, from the cached channel list,
	 * without reading its members. For callers that need only which channel is meant.
	 */
	async findChannelOnly(
		query: NameQuery,
	): Promise<Lookup<SlackChannel, SlackChannel>> {
		try {
			const channels = await this.#channels();
			return lookupOf(
				rankByName(
					queriesOf(query),
					channels.channels.flatMap(channelEntry),
					channelIdIn,
				),
				channels.truncated,
			);
		} catch (error) {
			return unreadable(error);
		}
	}

	/**
	 * Tells whether the user `userId` is a member of the channel `channelId` (`conversations.members`, not cached, so
	 * that someone who has just joined is seen). The checklists complete a step on it.
	 *
	 * @throws {Error} When the members cannot be read, or the list was longer than was read and `userId` was not in
	 *   what was.
	 */
	async isMember(channelId: string, userId: string): Promise<boolean> {
		const ids = await this.#channelMembers(channelId);
		if (ids.members.includes(userId)) {
			return true;
		}
		if (ids.truncated) {
			throw new Error(
				`the members of ${channelId} were more than could be read, so whether ${userId} is one is not known`,
			);
		}
		return false;
	}

	/**
	 * Reads the names of public channels by ID from the cached channel list, without reading their members.
	 *
	 * @returns For each of `channelIds` the list has, its name; one the list lacks (private, archived) is left out.
	 * @throws {Error} When the list cannot be read.
	 */
	async channelNamesById(
		channelIds: readonly string[],
	): Promise<Map<string, string>> {
		const wanted = new Set(channelIds);
		const names = new Map<string, string>();
		for (const channel of (await this.#channels()).channels) {
			const [entry] = channelEntry(channel);
			if (entry !== undefined && wanted.has(entry.item.channelId)) {
				names.set(entry.item.channelId, entry.item.name);
			}
		}
		return names;
	}

	/**
	 * Reads the names of `userIds` from Slack's user list, for the features that show people by name without
	 * mentioning them. Unlike the lookups, nobody is screened out: a deactivated user still has a name to show.
	 *
	 * @returns For each of `userIds` the list has, the name they go by (display name, else full name, else username)
	 *   and their username; one the list lacks is left out.
	 * @throws {Error} When the list cannot be read (the token is not set, a scope is missing, the rate is limited).
	 */
	async profiles(
		userIds: readonly string[],
	): Promise<Map<string, { name: string; username: string }>> {
		const users = await this.#users();
		const profiles = new Map<string, { name: string; username: string }>();
		for (const userId of new Set(userIds)) {
			const user = users.byId.get(userId);
			if (user === undefined) {
				continue;
			}
			const person = personOf(userId, user);
			profiles.set(userId, {
				name: person.displayName ?? person.realName ?? person.username,
				username: person.username,
			});
		}
		return profiles;
	}

	/** Returns the rule that tells whom a lookup may return, by the workspace and the guest setting. */
	async #screen(): Promise<Screen> {
		const [teamId, allowGuests] = await Promise.all([
			this.#slackTeam().catch((error: unknown) => {
				console.error("could not read the bot's Slack workspace", error);
				throw new SlackReadError({
					kind: "failed",
					error: "team_unknown",
				});
			}),
			this.#allowGuests().catch((error: unknown) => {
				console.error(
					"could not read whether guests may use the agent; leaving them out",
					error,
				);
				return false;
			}),
		]);
		return (profile) =>
			typeof profile.id === "string" &&
			profile.id !== "USLACKBOT" &&
			profile.deleted !== true &&
			profile.is_bot !== true &&
			profile.is_app_user !== true &&
			slackProfileIsOfWorkspace(profile, teamId) &&
			(allowGuests || !isGuest(profile));
	}

	#users(): Promise<UsersList> {
		return this.#cached("users.list", async () => {
			const { members, truncated } = await readSlackUsers(
				(params) => this.#call("users.list", params),
				USERS_PAGES,
			);
			const byId = new Map<string, Record<string, unknown>>();
			for (const member of members) {
				if (typeof member.id === "string") {
					byId.set(member.id, member);
				}
			}
			return { byId, truncated };
		});
	}

	#groups(): Promise<Record<string, unknown>[]> {
		return this.#cached("usergroups.list", async () => {
			const body = await this.#call(
				"usergroups.list",
				new URLSearchParams({
					include_users: "true",
					include_disabled: "false",
				}),
			);
			if (!Array.isArray(body.usergroups)) {
				throw new SlackReadError({
					kind: "failed",
					error: "usergroups.list returned no usergroups",
				});
			}
			return objectsOf(body.usergroups);
		});
	}

	#channels(): Promise<ChannelsList> {
		return this.#cached("conversations.list", async () => {
			const channels: Record<string, unknown>[] = [];
			let cursor = "";
			for (let page = 0; page < CHANNELS_PAGES; page++) {
				const params = new URLSearchParams({
					types: "public_channel",
					exclude_archived: "true",
					limit: String(CHANNELS_PAGE_SIZE),
				});
				if (cursor !== "") {
					params.set("cursor", cursor);
				}
				const body = await this.#call("conversations.list", params);
				if (!Array.isArray(body.channels)) {
					throw new SlackReadError({
						kind: "failed",
						error: "conversations.list returned no channels",
					});
				}
				channels.push(...objectsOf(body.channels));
				cursor = nextCursor(body);
				if (cursor === "") {
					return { channels, truncated: false };
				}
			}
			return { channels, truncated: true };
		});
	}

	async #channelMembers(channelId: string): Promise<IdsList> {
		const members: string[] = [];
		let cursor = "";
		for (let page = 0; page < CHANNEL_MEMBERS_PAGES; page++) {
			const params = new URLSearchParams({
				channel: channelId,
				limit: String(CHANNEL_MEMBERS_PAGE_SIZE),
			});
			if (cursor !== "") {
				params.set("cursor", cursor);
			}
			const body = await this.#call("conversations.members", params);
			const ids = stringsOf(body.members);
			if (ids === null) {
				throw new SlackReadError({
					kind: "failed",
					error: "conversations.members returned no members",
				});
			}
			members.push(...ids);
			cursor = nextCursor(body);
			if (cursor === "") {
				return { members, truncated: false };
			}
		}
		return { members, truncated: true };
	}

	/** Returns the list kept for `method`, reading it with `read` when none is kept or it is older than ten minutes. */
	#cached<T>(method: string, read: () => Promise<T>): Promise<T> {
		const key = `${method}\n${this.#token}`;
		const at = this.#now();
		const kept = this.#cache.get(key);
		if (kept !== undefined && kept.expiresAt > at) {
			return kept.value as Promise<T>;
		}
		if (this.#cache.size >= SWEEP_THRESHOLD) {
			for (const [entryKey, entry] of this.#cache) {
				if (entry.expiresAt <= at) {
					this.#cache.delete(entryKey);
				}
			}
		}
		const value = read();
		const entry = { expiresAt: at + CACHE_TTL_MS, value };
		this.#cache.set(key, entry);
		// A failure is not kept, so that the next lookup asks Slack again rather than repeating it for ten minutes.
		value.catch(() => {
			if (this.#cache.get(key) === entry) {
				this.#cache.delete(key);
			}
		});
		return value;
	}

	/**
	 * Calls a Slack Web API method with the bot token.
	 *
	 * @throws {SlackReadError} When the token is not set, Slack cannot be reached, limits the rate, lacks a scope or
	 *   refuses.
	 */
	async #call(
		method: string,
		params: URLSearchParams,
	): Promise<Record<string, unknown>> {
		if (this.#token === "") {
			throw new SlackReadError({ kind: "not_configured" });
		}
		let response: Response;
		try {
			response = await this.#fetch(`${SLACK_API}/${method}?${params}`, {
				headers: { Authorization: `Bearer ${this.#token}` },
			});
		} catch (error) {
			console.error(`Slack ${method} could not be called`, error);
			throw new SlackReadError({ kind: "failed", error: "unreachable" });
		}
		if (response.status === 429) {
			await response.body?.cancel();
			console.warn(`Slack ${method} limited the rate`);
			throw new SlackReadError({
				kind: "rate_limited",
				retryAfterSeconds: secondsOf(response.headers.get("Retry-After")),
			});
		}
		if (!response.ok) {
			await response.body?.cancel();
			console.error(`Slack ${method} answered HTTP ${response.status}`);
			throw new SlackReadError({
				kind: "failed",
				error: `http_${response.status}`,
			});
		}
		const body = objectOf(await response.json().catch(() => null));
		if (body?.ok === true) {
			return body;
		}
		const error = stringOf(body?.error) ?? "unexpected_response";
		console.warn(`Slack ${method} failed: ${error}`);
		if (error === "ratelimited") {
			throw new SlackReadError({
				kind: "rate_limited",
				retryAfterSeconds: null,
			});
		}
		if (error === "missing_scope") {
			throw new SlackReadError({
				kind: "missing_scope",
				scope: stringOf(body?.needed) ?? SCOPE_OF[method] ?? "unknown",
			});
		}
		throw new SlackReadError({ kind: "failed", error });
	}
}

/**
 * Builds the {@link SlackPeople} of the deployment: the bot's token `SLACK_BOT_TOKEN`, its workspace
 * (`slackTeamFrom`) and the guest setting in D1 (`accessFrom`).
 */
export function slackPeopleFor(env: Readonly<Partial<Env>>): SlackPeople {
	const fetcher: typeof fetch = (input, init) => fetch(input, init);
	const access = accessFrom(env);
	return new SlackPeople({
		botToken: env.SLACK_BOT_TOKEN ?? "",
		slackTeam: slackTeamFrom(env, fetcher),
		allowGuests: async () => (await access()).slackAllowGuests,
		fetch: fetcher,
	});
}

function lookupOf<T>(ranked: Ranked<T>, truncated: boolean): Lookup<T> {
	if (ranked.exact.length === 1) {
		return { status: "found", found: ranked.exact[0] };
	}
	const matched = ranked.exact.length > 0 ? ranked.exact : ranked.partial;
	if (matched.length > 0) {
		return {
			status: "candidates",
			candidates: matched.slice(0, MAX_CANDIDATES),
			more: matched.length > MAX_CANDIDATES,
			truncated,
		};
	}
	return {
		status: "not_found",
		near: ranked.near.slice(0, MAX_CANDIDATES),
		truncated,
	};
}

function unreadable(error: unknown): Lookup<never> {
	if (error instanceof SlackReadError) {
		return { status: "unreadable", reason: error.reason };
	}
	console.error("could not look up a name in Slack", error);
	return {
		status: "unreadable",
		reason: {
			kind: "failed",
			error: error instanceof Error ? error.message : String(error),
		},
	};
}

/**
 * Screens the user IDs of a group's or a channel's members. A member missing from `users.list` was deactivated
 * or is of another organization, unless the list was cut, when they could not be checked.
 */
function membersOf(
	ids: readonly string[] | null,
	users: UsersList,
	screen: Screen,
	idsTruncated: boolean,
): SlackMembers {
	const members: string[] = [];
	let excludedMembers = false;
	let membersIncomplete = idsTruncated;
	for (const userId of new Set(ids ?? [])) {
		const profile = users.byId.get(userId);
		if (profile === undefined) {
			if (users.truncated) {
				membersIncomplete = true;
			} else {
				excludedMembers = true;
			}
		} else if (screen(profile)) {
			members.push(userId);
		} else {
			excludedMembers = true;
		}
	}
	return { members, excludedMembers, membersIncomplete };
}

function personOf(userId: string, user: Record<string, unknown>): SlackPerson {
	const profile = objectOf(user.profile) ?? {};
	return {
		userId,
		displayName: stringOf(profile.display_name),
		realName: stringOf(profile.real_name) ?? stringOf(user.real_name),
		username: stringOf(user.name) ?? userId,
		title: stringOf(profile.title),
		guest: isGuest(user),
	};
}

function isGuest(user: Record<string, unknown>): boolean {
	return user.is_restricted === true || user.is_ultra_restricted === true;
}

/** Returns the entry of a user group to match by name, or none when it is disabled or has no ID. */
function groupEntry(
	group: Record<string, unknown>,
	users: UsersList,
	screen: Screen,
): NameEntry<SlackGroup>[] {
	const groupId = stringOf(group.id);
	if (
		groupId === null ||
		(typeof group.date_delete === "number" && group.date_delete > 0)
	) {
		return [];
	}
	const name = stringOf(group.name) ?? "";
	const handle = stringOf(group.handle) ?? "";
	const description = stringOf(group.description);
	const members = membersOf(stringsOf(group.users), users, screen, false);
	return [
		{
			item: { groupId, name, handle, description, ...members },
			id: groupId,
			names: [name, handle],
			descriptions: [description],
		},
	];
}

/** Returns the entry of a channel to match by name, or none when it is private, archived or has no ID. */
function channelEntry(
	channel: Record<string, unknown>,
): NameEntry<SlackChannel>[] {
	const channelId = stringOf(channel.id);
	if (
		channelId === null ||
		channel.is_archived === true ||
		channel.is_private === true
	) {
		return [];
	}
	const name = stringOf(channel.name) ?? "";
	const purpose = stringOf(objectOf(channel.purpose)?.value);
	return [
		{
			item: { channelId, name, purpose },
			id: channelId,
			names: [name, stringOf(channel.name_normalized)],
			descriptions: [purpose],
		},
	];
}

function userIdIn(text: string): string | null {
	return idIn(text, USER_MENTION, USER_ID);
}

function groupIdIn(text: string): string | null {
	return idIn(text, GROUP_MENTION, GROUP_ID);
}

function channelIdIn(text: string): string | null {
	return idIn(text, CHANNEL_MENTION, CHANNEL_ID);
}

function queriesOf(query: NameQuery): string[] {
	return [query.name, ...(query.aliases ?? [])]
		.slice(0, MAX_QUERIES)
		.map((text) => text.slice(0, MAX_QUERY_LENGTH));
}

function idIn(text: string, mention: RegExp, id: RegExp): string | null {
	const match = mention.exec(text);
	if (match !== null) {
		return match[1];
	}
	// The Chat SDK gives a post's `<@U0123ABCD>` to the conversation as `@U0123ABCD`, which the model passes on as is.
	const bare = text.replace(/^[@#]/, "");
	return id.test(bare) ? bare : null;
}

function nextCursor(body: Record<string, unknown>): string {
	return stringOf(objectOf(body.response_metadata)?.next_cursor) ?? "";
}

function secondsOf(header: string | null): number | null {
	const seconds = Number(header);
	return header !== null && header.trim() !== "" && Number.isFinite(seconds)
		? seconds
		: null;
}

function stringOf(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value : null;
}

function stringsOf(value: unknown): string[] | null {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: null;
}

function objectsOf(values: readonly unknown[]): Record<string, unknown>[] {
	return values.flatMap((value) => {
		const object = objectOf(value);
		return object === null ? [] : [object];
	});
}

function objectOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}
