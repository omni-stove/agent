import { chatPlatform, PLATFORMS, parsePlatform } from "../chat/platforms";
import type {
	ChatUser,
	Env,
	Platform,
	RegisteredUser,
	UserRegistry,
} from "../types";

export { PLATFORMS, parsePlatform };

const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const PLATFORM_ID = /^\S+$/;
// D1 binds at most 100 parameters per statement, less the one for the platform.
const LOGINS_PER_LOOKUP = 99;

/**
 * Normalizes a GitHub login as a user typed it (a leading `@` and surrounding spaces are dropped).
 *
 * @returns The login, or `null` if it cannot be a GitHub login.
 */
export function parseGitHubLogin(value: string): string | null {
	const login = value.trim().replace(/^@/, "");
	return GITHUB_LOGIN.test(login) ? login : null;
}

/**
 * Reads the user ID out of a user of `platform` as the conversation model passed it to a tool: a mention as the
 * platform writes it, an ID with a leading `@`, or the bare ID. Check the result with {@link isPlatformId}.
 *
 * @returns The ID, or `""` if `value` is not a string.
 */
export function mentionedUserId(platform: Platform, value: unknown): string {
	const raw = typeof value === "string" ? value.trim() : "";
	return chatPlatform(platform)?.mentionedUserId(raw) ?? raw.replace(/^@/, "");
}

/** Returns whether `value` can be a platform's user or channel ID. */
export function isPlatformId(value: string): boolean {
	return PLATFORM_ID.test(value);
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
 * {@link UserRegistry} over D1's `user_links`. Get the shared instance with {@link userRegistryFor}; construct
 * one directly only in tests.
 */
export class D1UserRegistry implements UserRegistry {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param options `now` (Unix epoch milliseconds) defaults to `Date.now`. */
	constructor(options: { db: D1Database; now?: () => number }) {
		this.#db = options.db;
		this.#now = options.now ?? Date.now;
	}

	async find(user: ChatUser): Promise<RegisteredUser | null> {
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
		// The registrar is checked in the same statement, so that one unregistered in the meantime cannot
		// still register someone else.
		const row = await this.#db
			.prepare(
				`INSERT INTO user_links (${COLUMNS})
				SELECT ?1, ?2, ?3, ?4, ?5, ?6
				WHERE (?1 = ?4 AND ?2 = ?5)
					OR EXISTS (SELECT 1 FROM user_links WHERE platform = ?4 AND user_id = ?5)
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
		// The remover is checked in the same statement, so that one unregistered in the meantime cannot still
		// unregister someone.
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

const registries = new WeakMap<D1Database, D1UserRegistry>();

/** Returns the {@link D1UserRegistry} for the Worker's D1 database, shared across requests in the isolate. */
export function userRegistryFor(env: Env): D1UserRegistry {
	let registry = registries.get(env.DB);
	if (registry === undefined) {
		registry = new D1UserRegistry({ db: env.DB });
		registries.set(env.DB, registry);
	}
	return registry;
}
