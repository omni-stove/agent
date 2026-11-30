import type {
	ChatUser,
	Platform,
	RegisteredUser,
	UserRegistry,
} from "./types";

interface UserLinkRow {
	platform: string;
	user_id: string;
	github_login: string;
	registered_by_platform: string | null;
	registered_by_user_id: string | null;
	created_at: number;
}

// GitHub's own rule for logins: alphanumerics and single hyphens, at most 39 characters.
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/**
 * {@link UserRegistry} over D1's `user_links` (migrations/0001_init.sql).
 *
 * Construct one per request from `env.DB`; it keeps no state of its own.
 */
export class D1UserRegistry implements UserRegistry {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async find(user: ChatUser): Promise<RegisteredUser | null> {
		const row = await this.#db
			.prepare("SELECT * FROM user_links WHERE platform = ? AND user_id = ?")
			.bind(user.platform, user.userId)
			.first<UserLinkRow>();
		return row === null ? null : toUser(row);
	}

	/**
	 * @throws If `githubLogin` is not a valid GitHub login, or `registeredBy` is not registered.
	 */
	async register(input: {
		user: ChatUser;
		githubLogin: string;
		registeredBy: ChatUser | null;
	}): Promise<RegisteredUser> {
		const login = input.githubLogin.trim().replace(/^@/, "");
		if (!GITHUB_LOGIN.test(login)) {
			throw new Error(
				`${JSON.stringify(input.githubLogin)} は GitHub のユーザー名として正しくありません`,
			);
		}
		const { registeredBy } = input;
		if (registeredBy !== null && (await this.find(registeredBy)) === null) {
			throw new Error("登録されていない人は、ほかの人を登録できません");
		}
		const row = await this.#db
			.prepare(
				`INSERT INTO user_links (platform, user_id, github_login, registered_by_platform, registered_by_user_id, created_at)
				VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT (platform, user_id) DO UPDATE SET github_login = excluded.github_login
				RETURNING *`,
			)
			.bind(
				input.user.platform,
				input.user.userId,
				login,
				registeredBy?.platform ?? null,
				registeredBy?.userId ?? null,
				this.#now(),
			)
			.first<UserLinkRow>();
		if (row === null) {
			throw new Error("user_links returned no row for the registered user");
		}
		return toUser(row);
	}
}

function toUser(row: UserLinkRow): RegisteredUser {
	return {
		platform: row.platform as Platform,
		userId: row.user_id,
		githubLogin: row.github_login,
		registeredBy:
			row.registered_by_platform === null || row.registered_by_user_id === null
				? null
				: {
						platform: row.registered_by_platform as Platform,
						userId: row.registered_by_user_id,
					},
		createdAt: row.created_at,
	};
}
