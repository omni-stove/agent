import type { Env } from "../types";

/** What makes two proposer results the same: the repo and the run that sent it. */
export interface ProposerRunKey {
	repo: string;
	runId: string;
}

/**
 * Remembers the proposer runs whose result the proposals webhook took, so that a result sent again does not file
 * its proposals twice. Get the Worker's with {@link proposerRunLogFor}.
 */
export interface ProposerRunLog {
	/**
	 * Records `key` as taken, unless it already is. `repo` is matched case-insensitively.
	 *
	 * @returns `true` if it was recorded now, `false` if the run was already taken.
	 */
	claim(key: ProposerRunKey): Promise<boolean>;
	/** Takes back a {@link claim} whose result was answered with an error before anything was filed, for a retry. */
	release(key: ProposerRunKey): Promise<void>;
}

/** {@link ProposerRunLog} over D1's `proposer_runs` (migrations/0023_proposer_runs.sql). */
export class D1ProposerRunLog implements ProposerRunLog {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async claim(key: ProposerRunKey): Promise<boolean> {
		const result = await this.#db
			.prepare(
				"INSERT INTO proposer_runs (repo, run_id, received_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
			)
			.bind(key.repo, key.runId, this.#now())
			.run();
		return (result.meta.changes ?? 0) > 0;
	}

	async release(key: ProposerRunKey): Promise<void> {
		await this.#db
			.prepare("DELETE FROM proposer_runs WHERE repo = ? AND run_id = ?")
			.bind(key.repo, key.runId)
			.run();
	}
}

/** Returns the {@link ProposerRunLog} over the Worker's D1 database (`DB`). */
export function proposerRunLogFor(env: Pick<Env, "DB">): ProposerRunLog {
	return new D1ProposerRunLog(env.DB);
}
