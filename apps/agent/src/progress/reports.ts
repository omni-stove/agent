import type { SqlRun } from "../agents/thread-schema";
import type { RepoName } from "../types";

/**
 * What a run's result told the thread: a PR's link, a `needs_decision` card (posted by the decisions desk), or a
 * failure.
 */
export type RunOutcome = "pull_request" | "decision" | "failed";

/**
 * The record of what a thread has told of its runs, merges and ready issues, over its SQLite (`run_reports`,
 * `merge_reports` and `ready_reports`, schema in src/agents/thread-schema.ts), so that the same fact delivered
 * twice, or by both a workflow's result and GitHub's event, is posted once.
 *
 * Every method runs synchronously and both checks and records, so a caller that posts only on `true` posts once
 * even when two deliveries interleave. `ProgressDesk` uses it; tests build one over node:sqlite.
 */
export class ProgressReports {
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
	 * Records that the result of run `runId` (post-json, which does not name the attempt) tells `outcome`.
	 *
	 * @returns `true` if the outcome is to be told: nothing was told of the run yet, or what was told differs
	 *   (taken as a re-run's result). `false` for a result already told, by itself or by the run's completion.
	 */
	resultArrived(repo: RepoName, runId: string, outcome: RunOutcome): boolean {
		const [row] = this.#run(
			"SELECT outcome FROM run_reports WHERE repo = ? AND run_id = ?",
			repo,
			runId,
		);
		if (row === undefined) {
			this.#run(
				"INSERT INTO run_reports (repo, run_id, outcome, run_attempt, reported_at) VALUES (?, ?, ?, NULL, ?)",
				repo,
				runId,
				outcome,
				this.#now(),
			);
			return true;
		}
		if (row.outcome === outcome) {
			return false;
		}
		// A completion that told nothing keeps its attempt: this result is of that attempt. After a different
		// outcome, the result is a re-run's, whose attempt is learnt when its completion arrives.
		this.#run(
			`UPDATE run_reports SET outcome = ?, reported_at = ?,
				run_attempt = CASE WHEN outcome IS NULL THEN run_attempt ELSE NULL END
			WHERE repo = ? AND run_id = ?`,
			outcome,
			this.#now(),
			repo,
			runId,
		);
		return true;
	}

	/**
	 * Records `workflow_run.completed` of attempt `attempt` of run `runId`.
	 *
	 * @param failed Whether the run ended in a way to be told as a failure.
	 * @returns `true` if the failure is to be told: `failed`, and the run has no record yet, or only of an earlier
	 *   attempt. `false` otherwise, including when the run's result arrived first (it is taken as this attempt's
	 *   and already told) and for a completion delivered again.
	 */
	runCompleted(
		repo: RepoName,
		runId: string,
		attempt: number,
		failed: boolean,
	): boolean {
		const [row] = this.#run(
			"SELECT outcome, run_attempt FROM run_reports WHERE repo = ? AND run_id = ?",
			repo,
			runId,
		);
		const outcome = failed ? "failed" : null;
		if (row === undefined) {
			this.#run(
				"INSERT INTO run_reports (repo, run_id, outcome, run_attempt, reported_at) VALUES (?, ?, ?, ?, ?)",
				repo,
				runId,
				outcome,
				attempt,
				this.#now(),
			);
			return failed;
		}
		if (row.run_attempt === null) {
			this.#run(
				"UPDATE run_reports SET run_attempt = ? WHERE repo = ? AND run_id = ?",
				attempt,
				repo,
				runId,
			);
			return false;
		}
		if (Number(row.run_attempt) >= attempt) {
			return false;
		}
		this.#run(
			"UPDATE run_reports SET outcome = ?, run_attempt = ?, reported_at = ? WHERE repo = ? AND run_id = ?",
			outcome,
			attempt,
			this.#now(),
			repo,
			runId,
		);
		return failed;
	}

	/**
	 * Records that CI Gate run `runId`'s failure is told for `issue`.
	 *
	 * @returns `true` if it is to be told: the run was not told yet, or was told for this same issue (a re-run's
	 *   result). `false` for the same run's result delivered for another issue of the same PR.
	 */
	ciGateFailed(repo: RepoName, runId: string, issue: number): boolean {
		const rows = this.#run(
			`INSERT INTO ci_gate_reports (repo, run_id, issue_number, reported_at) VALUES (?, ?, ?, ?)
			ON CONFLICT (repo, run_id) DO UPDATE SET reported_at = excluded.reported_at
			WHERE issue_number = excluded.issue_number
			RETURNING issue_number`,
			repo,
			runId,
			issue,
			this.#now(),
		);
		return rows.length > 0;
	}

	/** Records the merge of pull request `pr`. @returns `true` the first time, `false` when already told. */
	mergeArrived(repo: RepoName, pr: number): boolean {
		const rows = this.#run(
			`INSERT INTO merge_reports (repo, pr_number, reported_at) VALUES (?, ?, ?)
			ON CONFLICT (repo, pr_number) DO NOTHING
			RETURNING pr_number`,
			repo,
			pr,
			this.#now(),
		);
		return rows.length > 0;
	}

	/** Returns whether `repo`#`issue`'s readiness is no longer to be told (told already, or it has had a run). */
	readySettled(repo: RepoName, issue: number): boolean {
		const rows = this.#run(
			"SELECT 1 FROM ready_reports WHERE repo = ? AND issue_number = ?",
			repo,
			issue,
		);
		return rows.length > 0;
	}

	/** Records that `repo`#`issue` has had a run, so that a later label (a resume) is not told as readiness. */
	runSeen(repo: RepoName, issue: number): void {
		this.#run(
			`INSERT INTO ready_reports (repo, issue_number, announced, reported_at) VALUES (?, ?, 0, ?)
			ON CONFLICT (repo, issue_number) DO NOTHING`,
			repo,
			issue,
			this.#now(),
		);
	}

	/**
	 * Records that `repo`#`issue` is told to be ready to be worked on.
	 *
	 * @returns `true` if it is to be told, `false` if it was told already or has had a run.
	 */
	readyArrived(repo: RepoName, issue: number): boolean {
		const rows = this.#run(
			`INSERT INTO ready_reports (repo, issue_number, announced, reported_at) VALUES (?, ?, 1, ?)
			ON CONFLICT (repo, issue_number) DO NOTHING
			RETURNING issue_number`,
			repo,
			issue,
			this.#now(),
		);
		return rows.length > 0;
	}
}
