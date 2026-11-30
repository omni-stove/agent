import type { RepoName } from "../types";

/** D1's `threads`: which chat thread a parent issue belongs to, so the planner webhook can find the thread. */
export interface ThreadDirectory {
	/**
	 * Records that `threadId`'s current request is `repo`#`issueNumber`. A thread holds one row, so a later
	 * request of the same thread replaces the earlier one.
	 */
	link(input: {
		threadId: string;
		repo: RepoName;
		issueNumber: number;
	}): Promise<void>;
}

/** {@link ThreadDirectory} over D1's `threads` (migrations/0001_init.sql). */
export class D1ThreadDirectory implements ThreadDirectory {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async link(input: {
		threadId: string;
		repo: RepoName;
		issueNumber: number;
	}): Promise<void> {
		const now = this.#now();
		await this.#db
			.prepare(
				`INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at)
				VALUES (?1, ?2, ?3, ?4, ?4)
				ON CONFLICT (thread_id) DO UPDATE SET
					repo = excluded.repo,
					issue_number = excluded.issue_number,
					updated_at = excluded.updated_at`,
			)
			.bind(input.threadId, input.repo, input.issueNumber, now)
			.run();
	}

	/**
	 * Returns the thread whose current request is `repo`#`issueNumber`, or `null` if no thread has it (the issue
	 * was not filed by the agent, or the thread has moved on to a later request).
	 *
	 * `repo` is matched case-insensitively, as GitHub does: the planner sends the repository's canonical name,
	 * while the stored one comes from channels.json as someone typed it.
	 */
	async find(input: {
		repo: string;
		issueNumber: number;
	}): Promise<string | null> {
		// The unique index is on the exact repo, so two spellings could both match; the latest link wins.
		const row = await this.#db
			.prepare(
				`SELECT thread_id FROM threads
				WHERE repo = ?1 COLLATE NOCASE AND issue_number = ?2
				ORDER BY updated_at DESC
				LIMIT 1`,
			)
			.bind(input.repo, input.issueNumber)
			.first<{ thread_id: string }>();
		return row?.thread_id ?? null;
	}
}
