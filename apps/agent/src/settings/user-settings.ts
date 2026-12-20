import { DEFAULT_TIME_ZONE, type TimeZone } from "../i18n/time-zone";
import type { ChatUser } from "../types";

/** What each user set for themself, with `/config` or `user_settings`. Get it with {@link userSettingsFor}. */
export interface UserSettingsStore {
	/** Returns `user`'s time zone, {@link DEFAULT_TIME_ZONE} when they chose none. */
	timeZone(user: ChatUser): Promise<TimeZone>;
	/** Sets `user`'s time zone, which is theirs in every channel of their platform. */
	setTimeZone(user: ChatUser, zone: TimeZone): Promise<void>;
}

/** {@link UserSettingsStore} over D1's `user_settings` (migrations/0039_time_zones.sql). */
export class D1UserSettingsStore implements UserSettingsStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async timeZone(user: ChatUser): Promise<TimeZone> {
		const zone = await this.#db
			.prepare(
				"SELECT time_zone FROM user_settings WHERE platform = ? AND user_id = ?",
			)
			.bind(user.platform, user.userId)
			.first<string>("time_zone");
		return zone ?? DEFAULT_TIME_ZONE;
	}

	async setTimeZone(user: ChatUser, zone: TimeZone): Promise<void> {
		await this.#db
			.prepare(
				`INSERT INTO user_settings (platform, user_id, time_zone, updated_at) VALUES (?1, ?2, ?3, ?4)
				ON CONFLICT (platform, user_id) DO UPDATE SET time_zone = excluded.time_zone, updated_at = excluded.updated_at`,
			)
			.bind(user.platform, user.userId, zone, this.#now())
			.run();
	}
}

/** Returns the {@link D1UserSettingsStore} over the Worker's D1. */
export function userSettingsFor(env: { DB: D1Database }): UserSettingsStore {
	return new D1UserSettingsStore(env.DB);
}
