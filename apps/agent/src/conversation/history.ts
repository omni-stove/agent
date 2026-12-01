import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { ChatUser, Platform } from "../types";

/** One earlier exchange of a thread: a user's post, or the agent's reply posted to the thread. */
export type HistoryEntry =
	| {
			role: "user";
			user: ChatUser;
			text: string;
			at: number;
			/** The request that was open when the post was made, or `null`/absent when none was. */
			requestId?: number | null;
	  }
	| { role: "agent"; text: string; at: number };

// A long post (a pasted log) would otherwise be resent in full on every later turn's prompt.
const MAX_TEXT_LENGTH = 2000;

/**
 * The thread's earlier posts and replies, over the thread Agent's SQLite table `exchanges` (schema in
 * src/agents/thread-schema.ts).
 *
 * ThreadSession reads the latest entries before a turn, so the conversation model sees what was said before the
 * turn's posts, and records the turn's posts and reply after it. Replies shown to one user alone are not
 * recorded, since they may hold a link meant for that user only.
 */
export class ThreadHistory {
	readonly #run: SqlRun;
	readonly #now: () => number;

	/**
	 * @param run Executes one statement; see {@link SqlRun}. The schema must already be migrated.
	 * @param now Unix epoch milliseconds; defaults to `Date.now`.
	 */
	constructor(run: SqlRun, now: () => number = Date.now) {
		this.#run = run;
		this.#now = now;
	}

	/**
	 * Returns the thread's latest `limit` entries, oldest first. Texts longer than {@link MAX_TEXT_LENGTH} are cut
	 * with {@link clipHistoryText} unless `clip` is `false`, which keeps them whole.
	 */
	recent(limit: number, clip = true): HistoryEntry[] {
		return this.#run(
			"SELECT * FROM (SELECT * FROM exchanges ORDER BY id DESC LIMIT ?) ORDER BY id",
			limit,
		).map((row) => toEntry(row, clip));
	}

	/**
	 * Appends a turn: `posts` by `user`, oldest first, then the agent's `reply` when it is not `null`. Blank texts
	 * are skipped. `at` stamps them; it defaults to now.
	 * `requestId` is the request open during the turn, which the posts are tied to; `null` when none was.
	 */
	record(
		user: ChatUser,
		posts: readonly string[],
		reply: string | null,
		at: number = this.#now(),
		requestId: number | null = null,
	): void {
		for (const post of posts) {
			this.#insert("user", user, post, at, requestId);
		}
		if (reply !== null) {
			this.#insert("agent", null, reply, at, null);
		}
	}

	#insert(
		role: "user" | "agent",
		user: ChatUser | null,
		text: string,
		at: number,
		requestId: number | null,
	): void {
		const trimmed = text.trim();
		if (trimmed === "") {
			return;
		}
		this.#run(
			"INSERT INTO exchanges (role, platform, user_id, text, at, request_id) VALUES (?, ?, ?, ?, ?, ?)",
			role,
			user?.platform ?? null,
			user?.userId ?? null,
			trimmed,
			at,
			requestId,
		);
	}
}

/** Cuts `text` to {@link MAX_TEXT_LENGTH} characters, marking the cut with `…`. */
export function clipHistoryText(text: string): string {
	return text.length > MAX_TEXT_LENGTH
		? `${text.slice(0, MAX_TEXT_LENGTH)}…`
		: text;
}

function toEntry(row: Record<string, SqlValue>, clip: boolean): HistoryEntry {
	const text = clip ? clipHistoryText(String(row.text)) : String(row.text);
	const at = Number(row.at);
	if (row.role === "agent") {
		return { role: "agent", text, at };
	}
	const user = {
		platform: row.platform as Platform,
		userId: String(row.user_id),
	};
	return row.request_id === null
		? { role: "user", user, text, at }
		: { role: "user", user, text, at, requestId: Number(row.request_id) };
}
