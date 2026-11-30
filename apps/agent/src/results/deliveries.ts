/** What makes two results the same: the run that sent it (as its OIDC token says) and the envelope's `kind`. */
export interface ResultDeliveryKey {
	repo: string;
	runId: string;
	runAttempt: number;
	kind: string;
}

/**
 * Remembers the results the result webhook handed to the threads, so that a result sent again is not told twice.
 */
export interface ResultDeliveryLog {
	/** Returns whether a result with `key` was already delivered. `repo` is matched case-insensitively. */
	delivered(key: ResultDeliveryKey): Promise<boolean>;
	/** Records that the result with `key` was delivered. Recording it again is not an error. */
	record(key: ResultDeliveryKey): Promise<void>;
}

/** {@link ResultDeliveryLog} over D1's `result_deliveries` (migrations/0005_result_deliveries.sql). */
export class D1ResultDeliveryLog implements ResultDeliveryLog {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async delivered(key: ResultDeliveryKey): Promise<boolean> {
		const row = await this.#db
			.prepare(
				"SELECT 1 AS found FROM result_deliveries WHERE repo = ? AND run_id = ? AND run_attempt = ? AND kind = ?",
			)
			.bind(key.repo, key.runId, key.runAttempt, key.kind)
			.first("found");
		return row !== null;
	}

	async record(key: ResultDeliveryKey): Promise<void> {
		await this.#db
			.prepare(
				"INSERT INTO result_deliveries (repo, run_id, run_attempt, kind, delivered_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
			)
			.bind(key.repo, key.runId, key.runAttempt, key.kind, this.#now())
			.run();
	}
}
