import type {
	ChatUser,
	Env,
	InitialUser,
	Platform,
	RegisteredUser,
	UserRegistry,
} from "../types";

/** The platforms the agent talks on, for validating user input and configuration. */
export const PLATFORMS: readonly Platform[] = ["slack"];

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
// `:` `=` `,` separate the fields of INITIAL_USERS, so an ID containing them could not be written there.
const PLATFORM_ID = /^[^\s:=,]+$/;
const INITIAL_USER_ENTRY = /^([^:=]+):([^:=]+)=([^:=]+)$/;
// D1 binds at most 100 parameters per statement, and the initial users are seeded by one statement with three
// parameters each (plus the time), so that seeding stays a single atomic "only if empty" write.
const MAX_INITIAL_USERS = 33;
// The same limit of 100 parameters, less the one for the platform.
const LOGINS_PER_LOOKUP = 99;

/** Returns `value` as a {@link Platform}, or `null` if the agent does not talk on it. */
export function parsePlatform(value: string): Platform | null {
	return PLATFORMS.find((platform) => platform === value) ?? null;
}

/**
 * Normalizes a GitHub login as a user typed it (a leading `@` and surrounding spaces are dropped).
 *
 * @returns The login, or `null` if it cannot be a GitHub login.
 */
export function parseGitHubLogin(value: string): string | null {
	const login = value.trim().replace(/^@/, "");
	return GITHUB_LOGIN.test(login) ? login : null;
}

// Slack sends a mention as <@U012AB3CD> or <@U012AB3CD|name>; the model may pass it on as is.
const MENTION = /^<@([^|>]+)(?:\|[^>]*)?>$/;

/**
 * Reads the user ID out of a user as the conversation model passed it to a tool: a mention, an ID with a
 * leading `@`, or the bare ID. Check the result with {@link isPlatformId}.
 *
 * @returns The ID, or `""` if `value` is not a string.
 */
export function mentionedUserId(value: unknown): string {
	const raw = typeof value === "string" ? value.trim() : "";
	return MENTION.exec(raw)?.[1] ?? raw.replace(/^@/, "");
}

/** Returns whether `value` can be a platform's user or channel ID. */
export function isPlatformId(value: string): boolean {
	return PLATFORM_ID.test(value);
}

/**
 * Parses the `INITIAL_USERS` secret: comma-separated `platform:userId=githubLogin`, spaces allowed around
 * each entry. An empty value means no initial users.
 *
 * @throws With a message naming the bad entry if an entry is malformed, a user appears twice, or there are
 *   more than 33 entries.
 */
export function parseInitialUsers(value: string): InitialUser[] {
	const entries = value
		.split(",")
		.map((entry) => entry.trim())
		.filter((entry) => entry !== "");
	if (entries.length > MAX_INITIAL_USERS) {
		throw new Error(
			`INITIAL_USERS has ${entries.length} entries; list at most ${MAX_INITIAL_USERS} and register the rest from chat`,
		);
	}
	const seen = new Set<string>();
	return entries.map((entry) => {
		const user = parseInitialUser(entry);
		if (user === null) {
			throw new Error(
				`INITIAL_USERS entry ${JSON.stringify(entry)} must be platform:userId=githubLogin with platform one of ${PLATFORMS.join(", ")}`,
			);
		}
		const key = `${user.platform}:${user.userId}`;
		if (seen.has(key)) {
			throw new Error(`INITIAL_USERS lists ${key} more than once`);
		}
		seen.add(key);
		return user;
	});
}

function parseInitialUser(entry: string): InitialUser | null {
	const match = INITIAL_USER_ENTRY.exec(entry);
	if (match === null) {
		return null;
	}
	const [, platformName, userId, login] = match;
	const platform = parsePlatform(platformName);
	const githubLogin = parseGitHubLogin(login);
	if (platform === null || githubLogin === null || !isPlatformId(userId)) {
		return null;
	}
	return { platform, userId, githubLogin };
}

interface UserLinkRow {
	platform: string;
	user_id: string;
	github_login: string;
	registered_by_platform: string | null;
	registered_by_user_id: string | null;
	created_at: number;
}

const COLUMNS =
	"platform, user_id, github_login, registered_by_platform, registered_by_user_id, created_at";

/**
 * {@link UserRegistry} over D1's `user_links`.
 *
 * Before its first read or write, it stores `initialUsers` if (and only if) no user is registered yet, so the
 * first users come from `INITIAL_USERS` and come back only if `user_links` is emptied by hand (`unregister` never
 * removes the last user). Get the shared
 * instance with {@link userRegistryFor}; construct one directly only in tests.
 */
export class D1UserRegistry implements UserRegistry {
	readonly #db: D1Database;
	readonly #initialUsers: readonly InitialUser[];
	readonly #now: () => number;
	#seeded: Promise<void> | null = null;

	/**
	 * @param options `initialUsers` from {@link parseInitialUsers}; `now` (Unix epoch milliseconds) defaults to
	 *   `Date.now`.
	 */
	constructor(options: {
		db: D1Database;
		initialUsers: readonly InitialUser[];
		now?: () => number;
	}) {
		this.#db = options.db;
		this.#initialUsers = options.initialUsers;
		this.#now = options.now ?? Date.now;
	}

	async find(user: ChatUser): Promise<RegisteredUser | null> {
		await this.#seed();
		const row = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM user_links WHERE platform = ? AND user_id = ?`,
			)
			.bind(user.platform, user.userId)
			.first<UserLinkRow>();
		return row === null ? null : toRegisteredUser(row);
	}

	async findByGitHubLogins(input: {
		platform: Platform;
		githubLogins: readonly string[];
	}): Promise<RegisteredUser[]> {
		await this.#seed();
		const logins = [
			...new Set(input.githubLogins.map((login) => login.toLowerCase())),
		];
		const found: RegisteredUser[] = [];
		for (let start = 0; start < logins.length; start += LOGINS_PER_LOOKUP) {
			const chunk = logins.slice(start, start + LOGINS_PER_LOOKUP);
			const { results } = await this.#db
				.prepare(
					`SELECT ${COLUMNS} FROM user_links
					WHERE platform = ?1 AND github_login COLLATE NOCASE IN (${chunk.map((_, index) => `?${index + 2}`).join(", ")})`,
				)
				.bind(input.platform, ...chunk)
				.all<UserLinkRow>();
			found.push(...results.map(toRegisteredUser));
		}
		return found;
	}

	async register(input: {
		user: ChatUser;
		githubLogin: string;
		registeredBy: ChatUser;
	}): Promise<RegisteredUser> {
		await this.#seed();
		// The registrar is checked in the same statement, so that one unregistered in the meantime cannot
		// still register someone.
		const row = await this.#db
			.prepare(
				`INSERT INTO user_links (${COLUMNS})
				SELECT ?1, ?2, ?3, ?4, ?5, ?6
				WHERE EXISTS (SELECT 1 FROM user_links WHERE platform = ?4 AND user_id = ?5)
				ON CONFLICT (platform, user_id) DO UPDATE SET github_login = excluded.github_login
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.user.platform,
				input.user.userId,
				input.githubLogin,
				input.registeredBy.platform,
				input.registeredBy.userId,
				this.#now(),
			)
			.first<UserLinkRow>();
		if (row === null) {
			const { platform, userId } = input.registeredBy;
			throw new Error(
				`${platform}:${userId} is not registered, so cannot register others`,
			);
		}
		return toRegisteredUser(row);
	}

	async unregister(input: {
		user: ChatUser;
		unregisteredBy: ChatUser;
	}): Promise<boolean> {
		await this.#seed();
		// The remover is checked in the same statement, so that two users unregistering each other at once cannot
		// both succeed and leave no one to register others.
		const result = await this.#db
			.prepare(
				`DELETE FROM user_links
				WHERE platform = ?1 AND user_id = ?2
				AND NOT (?1 = ?3 AND ?2 = ?4)
				AND EXISTS (SELECT 1 FROM user_links WHERE platform = ?3 AND user_id = ?4)`,
			)
			.bind(
				input.user.platform,
				input.user.userId,
				input.unregisteredBy.platform,
				input.unregisteredBy.userId,
			)
			.run();
		return result.meta.changes > 0;
	}

	#seed(): Promise<void> {
		if (this.#seeded === null) {
			this.#seeded = this.#insertInitialUsers().catch((error: unknown) => {
				this.#seeded = null;
				throw error;
			});
		}
		return this.#seeded;
	}

	async #insertInitialUsers(): Promise<void> {
		if (this.#initialUsers.length === 0) {
			return;
		}
		const rows = this.#initialUsers.map((_, index) => {
			const first = index * 3 + 2;
			return `(?${first}, ?${first + 1}, ?${first + 2})`;
		});
		const bindings = this.#initialUsers.flatMap((user) => [
			user.platform,
			user.userId,
			user.githubLogin,
		]);
		// One statement, so that two isolates starting at once cannot both see an empty table and both seed it.
		await this.#db
			.prepare(
				`INSERT INTO user_links (${COLUMNS})
				SELECT column1, column2, column3, NULL, NULL, ?1
				FROM (VALUES ${rows.join(", ")})
				WHERE NOT EXISTS (SELECT 1 FROM user_links)`,
			)
			.bind(this.#now(), ...bindings)
			.run();
	}
}

function toRegisteredUser(row: UserLinkRow): RegisteredUser {
	return {
		...toChatUser(row.platform, row.user_id),
		githubLogin: row.github_login,
		registeredBy:
			row.registered_by_platform === null || row.registered_by_user_id === null
				? null
				: toChatUser(row.registered_by_platform, row.registered_by_user_id),
		createdAt: row.created_at,
	};
}

function toChatUser(platformName: string, userId: string): ChatUser {
	const platform = parsePlatform(platformName);
	if (platform === null) {
		throw new Error(`user_links refers to unknown platform ${platformName}`);
	}
	return { platform, userId };
}

const registries = new WeakMap<D1Database, Map<string, D1UserRegistry>>();

/**
 * Returns the {@link D1UserRegistry} for the Worker's D1 database and `INITIAL_USERS`, shared across requests
 * in the isolate so that the initial users are checked once per isolate rather than on every lookup.
 *
 * @throws If `INITIAL_USERS` is malformed (see {@link parseInitialUsers}).
 */
export function userRegistryFor(env: Env): D1UserRegistry {
	let byInitialUsers = registries.get(env.DB);
	if (byInitialUsers === undefined) {
		byInitialUsers = new Map();
		registries.set(env.DB, byInitialUsers);
	}
	let registry = byInitialUsers.get(env.INITIAL_USERS);
	if (registry === undefined) {
		registry = new D1UserRegistry({
			db: env.DB,
			initialUsers: parseInitialUsers(env.INITIAL_USERS),
		});
		byInitialUsers.set(env.INITIAL_USERS, registry);
	}
	return registry;
}
