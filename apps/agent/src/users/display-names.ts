import type { ChatUser, Platform } from "../types";

// D1 binds at most 100 parameters per statement; one goes to the platform.
const IDS_PER_LOOKUP = 99;
const MAX_NAME_LENGTH = 100;

/** A user's ID on a platform and the name they go by there. */
export interface DisplayName {
	userId: string;
	name: string;
}

/**
 * Stores the names users go by on `platform` into `user_links.display_name`, for the users who are registered.
 * A name that is blank after trimming is skipped, and one longer than 100 characters is cut there. Rows whose
 * name is already the same are not written.
 *
 * Used by the Teams adapter with the sender and the mentioned users of each incoming activity, so that later
 * posts can name them (see {@link displayNames}).
 */
export async function recordDisplayNames(
	db: D1Database,
	platform: Platform,
	names: readonly DisplayName[],
): Promise<void> {
	const byId = new Map<string, string>();
	for (const { userId, name } of names) {
		const trimmed = name.trim().slice(0, MAX_NAME_LENGTH);
		if (userId !== "" && trimmed !== "") {
			byId.set(userId, trimmed);
		}
	}
	if (byId.size === 0) {
		return;
	}
	await db.batch(
		[...byId].map(([userId, name]) =>
			db
				.prepare(
					`UPDATE user_links SET display_name = ?3
					WHERE platform = ?1 AND user_id = ?2 AND display_name IS NOT ?3`,
				)
				.bind(platform, userId, name),
		),
	);
}

/**
 * Returns the name `user` is known by to the agent: their stored display name, else their GitHub login.
 *
 * Used to name the requester in the documents the agent writes (`documentOriginOf`).
 *
 * @returns `null` when `user` is not registered, or the lookup fails (logged), since the name is only a label.
 */
export async function knownName(
	db: D1Database,
	user: ChatUser,
): Promise<string | null> {
	try {
		const row = await db
			.prepare(
				`SELECT display_name, github_login FROM user_links
				WHERE platform = ?1 AND user_id = ?2`,
			)
			.bind(user.platform, user.userId)
			.first<{ display_name: string | null; github_login: string }>();
		return row === null ? null : (row.display_name ?? row.github_login);
	} catch (error) {
		console.warn(
			`could not look up the name of ${user.platform} user ${user.userId}`,
			error,
		);
		return null;
	}
}

/**
 * Looks up the stored names of the users `userIds` of `platform`.
 *
 * @returns The names by user ID; a user who is not registered or whose name is not known yet is left out.
 */
export async function displayNames(
	db: D1Database,
	platform: Platform,
	userIds: readonly string[],
): Promise<Map<string, string>> {
	const ids = [...new Set(userIds)];
	const found = new Map<string, string>();
	for (let start = 0; start < ids.length; start += IDS_PER_LOOKUP) {
		const chunk = ids.slice(start, start + IDS_PER_LOOKUP);
		const { results } = await db
			.prepare(
				`SELECT user_id, display_name FROM user_links
				WHERE platform = ?1 AND display_name IS NOT NULL
				AND user_id IN (${chunk.map((_, index) => `?${index + 2}`).join(", ")})`,
			)
			.bind(platform, ...chunk)
			.all<{ user_id: string; display_name: string }>();
		for (const row of results) {
			found.set(row.user_id, row.display_name);
		}
	}
	return found;
}
