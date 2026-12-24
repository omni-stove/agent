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

/** A request of some thread, as {@link RequestDirectory.recentRequests} lists it. */
export interface RecentRequest {
	/** The Chat SDK thread ID. */
	threadId: string;
	/** The request's parent issue. */
	issueNumber: number;
}

/** The requests filed from every thread, read from D1's `threads` and `issue_links`. */
export interface RequestDirectory {
	/**
	 * Returns the parent issues on `repo` filed from threads other than `excludeThreadId` that were filed, or got
	 * a child issue, at or after `since` (Unix epoch milliseconds), most recent first, at most `limit` of them.
	 * `repo` is matched case-insensitively.
	 *
	 * Used by `request`'s `open` to find the requests a new one may overlap; whether each is still open is read from
	 * GitHub.
	 */
	recentRequests(input: {
		repo: string;
		excludeThreadId: string;
		since: number;
		limit: number;
	}): Promise<RecentRequest[]>;
}

/** {@link ThreadDirectory} and {@link RequestDirectory} over D1's `threads` (migrations/0001_init.sql) and `issue_links`. */
export class D1ThreadDirectory implements ThreadDirectory, RequestDirectory {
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
	 * while the stored one comes from the channel binding as someone typed it.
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

	async recentRequests(input: {
		repo: string;
		excludeThreadId: string;
		since: number;
		limit: number;
	}): Promise<RecentRequest[]> {
		// `threads` keeps only a thread's latest request, so an earlier one of the same thread that was filed is
		// found through the children `issue_links` holds for it.
		const { results } = await this.#db
			.prepare(
				`SELECT thread_id, issue_number, MAX(at) AS at FROM (
					SELECT thread_id, issue_number, updated_at AS at FROM threads
					WHERE repo = ?1 COLLATE NOCASE AND issue_number IS NOT NULL
					UNION ALL
					SELECT thread_id, parent_issue_number, created_at FROM issue_links
					WHERE repo = ?1
				)
				WHERE thread_id <> ?2 AND at >= ?3
				GROUP BY thread_id, issue_number
				ORDER BY at DESC
				LIMIT ?4`,
			)
			.bind(input.repo, input.excludeThreadId, input.since, input.limit)
			.all<{ thread_id: string; issue_number: number }>();
		return results.map((row) => ({
			threadId: row.thread_id,
			issueNumber: row.issue_number,
		}));
	}
}
