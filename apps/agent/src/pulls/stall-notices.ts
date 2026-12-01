/** What makes two stalled-PR notices the same: the PR and the CI Gate run that stalled it. */
export interface StallNoticeKey {
	repo: string;
	prNumber: number;
	runId: string;
}

/**
 * Remembers the stalled PRs the GitHub webhook told the bound channels of, so that CI Gate's comment delivered
 * again (an edit, or a redelivery) is not told twice.
 */
export interface StallNoticeLog {
	/** Returns whether a notice with `key` was already told. `repo` is matched case-insensitively. */
	notified(key: StallNoticeKey): Promise<boolean>;
	/** Records that the notice with `key` was told. Recording it again is not an error. */
	record(key: StallNoticeKey): Promise<void>;
}

/** {@link StallNoticeLog} over D1's `stall_notices` (migrations/0009_stall_notices.sql). */
export class D1StallNoticeLog implements StallNoticeLog {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async notified(key: StallNoticeKey): Promise<boolean> {
		const row = await this.#db
			.prepare(
				"SELECT 1 AS found FROM stall_notices WHERE repo = ? AND pr_number = ? AND run_id = ?",
			)
			.bind(key.repo, key.prNumber, key.runId)
			.first("found");
		return row !== null;
	}

	async record(key: StallNoticeKey): Promise<void> {
		await this.#db
			.prepare(
				"INSERT INTO stall_notices (repo, pr_number, run_id, notified_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
			)
			.bind(key.repo, key.prNumber, key.runId, this.#now())
			.run();
	}
}
