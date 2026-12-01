import type {
	IssueRunLookup,
	RepoName,
	RunLedger,
	RunProgress,
	RunRecord,
	RunStatus,
	RunWorkflow,
	WorkflowRunConclusion,
} from "../types";

interface RunRow {
	id: number;
	repo: string;
	issue_number: number;
	workflow: string;
	run_id: string | null;
	status: string;
	labeled_at: number | null;
	started_at: number | null;
	finished_at: number | null;
	display_title: string | null;
	run_attempt: number | null;
	conclusion: string | null;
	stalled_at: number | null;
}

const COLUMNS =
	"id, repo, issue_number, workflow, run_id, status, labeled_at, started_at, finished_at, display_title, run_attempt, conclusion, stalled_at";

// `status <> 'finished'` is spelled as the partial index runs_active's condition so that the index is used.
const ACTIVE =
	"status <> 'finished' AND (status = 'running' OR stalled_at IS NULL)";

// Whether an event of attempt ?2 (NULL: a result or notification, which knows no attempt) may move the run's
// row. A running row takes any event of its attempt or a later one, so that requested and in_progress of the
// same attempt both land and a late event of an earlier attempt does not. A finished row only takes a later
// attempt (a re-run keeps the run ID), so that a late or redelivered event of the attempt that finished, or a
// result, leaves it as it is. A row written from a notification has no attempt and counts as the first.
const MOVABLE = `(
	(status = 'running' AND (?2 IS NULL OR COALESCE(run_attempt, 0) <= ?2))
	OR (status = 'finished' AND ?2 IS NOT NULL AND COALESCE(run_attempt, 1) < ?2)
)`;

/**
 * {@link RunLedger} over D1's `runs` (migrations/0002_runs.sql, 0003_runs_workflow_run.sql,
 * 0004_reconcile.sql).
 *
 * Several Worker requests may write the same run at once (a redelivered webhook, or `requested` and
 * `in_progress` arriving together), so every statement is guarded to be a no-op when another one got there
 * first, and the row is then read back by its run ID.
 */
export class D1RunLedger implements RunLedger, IssueRunLookup {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async expect(input: {
		repo: RepoName;
		issueNumber: number;
		workflow: RunWorkflow;
	}): Promise<RunRecord> {
		const row = await this.#db
			.prepare(
				`INSERT INTO runs (repo, issue_number, workflow, status, labeled_at)
				VALUES (?1, ?2, ?3, 'expected', ?4)
				ON CONFLICT (repo, issue_number, workflow) WHERE status = 'expected'
				DO UPDATE SET labeled_at = excluded.labeled_at, stalled_at = NULL
				RETURNING ${COLUMNS}`,
			)
			.bind(input.repo, input.issueNumber, input.workflow, this.#now())
			.first<RunRow>();
		if (row === null) {
			throw new Error(
				`runs: no row returned when expecting ${input.workflow} on ${input.repo}#${input.issueNumber}`,
			);
		}
		return toRecord(row);
	}

	async start(input: RunProgress): Promise<RunRecord> {
		const now = this.#now();
		const moved = await this.#db
			.prepare(
				`UPDATE runs SET
					status = 'running',
					run_attempt = COALESCE(?2, run_attempt),
					display_title = COALESCE(?3, display_title),
					started_at = CASE WHEN status = 'running' THEN started_at ELSE ?4 END,
					finished_at = NULL,
					conclusion = NULL
				WHERE run_id = ?1 AND ${MOVABLE}
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.runId,
				input.runAttempt ?? null,
				input.displayTitle ?? null,
				now,
			)
			.first<RunRow>();
		if (moved !== null) {
			return toRecord(moved);
		}
		return this.#claimOrInsert(input, "running", null, now);
	}

	async finish(
		input: RunProgress & { conclusion?: WorkflowRunConclusion },
	): Promise<RunRecord> {
		const now = this.#now();
		const moved = await this.#db
			.prepare(
				`UPDATE runs SET
					status = 'finished',
					run_attempt = COALESCE(?2, run_attempt),
					display_title = COALESCE(?3, display_title),
					-- A finished row moved on by a later attempt's end never saw that attempt start.
					started_at = CASE WHEN status = 'running' THEN started_at END,
					finished_at = ?4,
					conclusion = ?5
				WHERE run_id = ?1 AND ${MOVABLE}
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.runId,
				input.runAttempt ?? null,
				input.displayTitle ?? null,
				now,
				input.conclusion ?? null,
			)
			.first<RunRow>();
		if (moved !== null) {
			return toRecord(moved);
		}
		return this.#claimOrInsert(
			input,
			"finished",
			input.conclusion ?? null,
			now,
		);
	}

	async find(runId: string): Promise<RunRecord | null> {
		const row = await this.#db
			.prepare(`SELECT ${COLUMNS} FROM runs WHERE run_id = ?1`)
			.bind(runId)
			.first<RunRow>();
		return row === null ? null : toRecord(row);
	}

	async active(): Promise<RunRecord[]> {
		const { results } = await this.#db
			.prepare(`SELECT ${COLUMNS} FROM runs WHERE ${ACTIVE} ORDER BY id`)
			.all<RunRow>();
		return results.map(toRecord);
	}

	async activeOn(input: {
		repo: string;
		issueNumber: number;
	}): Promise<RunRecord[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM runs WHERE repo = ?1 AND issue_number = ?2 AND ${ACTIVE} ORDER BY id`,
			)
			.bind(input.repo, input.issueNumber)
			.all<RunRow>();
		return results.map(toRecord);
	}

	async activeCount(): Promise<number> {
		const count = await this.#db
			.prepare(`SELECT COUNT(*) AS count FROM runs WHERE ${ACTIVE}`)
			.first<number>("count");
		return count ?? 0;
	}

	async markStalled(input: {
		id: number;
		labeledAt: number;
	}): Promise<RunRecord | null> {
		const row = await this.#db
			.prepare(
				`UPDATE runs SET stalled_at = ?3
				WHERE id = ?1 AND status = 'expected' AND labeled_at = ?2 AND stalled_at IS NULL
				RETURNING ${COLUMNS}`,
			)
			.bind(input.id, input.labeledAt, this.#now())
			.first<RunRow>();
		return row === null ? null : toRecord(row);
	}

	/**
	 * For a run ID not recorded yet: gives the issue's `expected` row for the workflow the run and `status`, or
	 * makes a new row if there is none. When the run ID is recorded (the row would not move, or another request
	 * wrote it meanwhile), returns that row unchanged; the `expected` row then waits for a later run.
	 */
	async #claimOrInsert(
		input: RunProgress,
		status: Exclude<RunStatus, "expected">,
		conclusion: WorkflowRunConclusion | null,
		now: number,
	): Promise<RunRecord> {
		const values = [
			input.repo,
			input.issueNumber,
			input.workflow,
			input.runId,
			status,
			now,
			input.runAttempt ?? null,
			input.displayTitle ?? null,
			conclusion,
		];
		const claimed = await this.#db
			.prepare(
				`UPDATE runs SET
					status = ?5,
					run_id = ?4,
					started_at = CASE WHEN ?5 = 'running' THEN ?6 END,
					finished_at = CASE WHEN ?5 = 'finished' THEN ?6 END,
					run_attempt = ?7,
					display_title = ?8,
					conclusion = ?9,
					stalled_at = NULL
				WHERE repo = ?1 AND issue_number = ?2 AND workflow = ?3 AND status = 'expected'
					AND NOT EXISTS (SELECT 1 FROM runs WHERE run_id = ?4)
				RETURNING ${COLUMNS}`,
			)
			.bind(...values)
			.first<RunRow>();
		if (claimed !== null) {
			return toRecord(claimed);
		}
		const inserted = await this.#db
			.prepare(
				`INSERT INTO runs (repo, issue_number, workflow, run_id, status, started_at, finished_at, run_attempt, display_title, conclusion)
				VALUES (?1, ?2, ?3, ?4, ?5, CASE WHEN ?5 = 'running' THEN ?6 END, CASE WHEN ?5 = 'finished' THEN ?6 END, ?7, ?8, ?9)
				ON CONFLICT DO NOTHING
				RETURNING ${COLUMNS}`,
			)
			.bind(...values)
			.first<RunRow>();
		if (inserted !== null) {
			return toRecord(inserted);
		}
		const recorded = await this.find(input.runId);
		if (recorded === null) {
			throw new Error(`runs: run ${input.runId} was neither written nor found`);
		}
		return recorded;
	}
}

function toRecord(row: RunRow): RunRecord {
	return {
		id: row.id,
		repo: row.repo as RepoName,
		issueNumber: row.issue_number,
		workflow: row.workflow as RunWorkflow,
		runId: row.run_id,
		status: row.status as RunStatus,
		labeledAt: row.labeled_at,
		startedAt: row.started_at,
		finishedAt: row.finished_at,
		displayTitle: row.display_title,
		runAttempt: row.run_attempt,
		conclusion: row.conclusion as WorkflowRunConclusion | null,
		stalledAt: row.stalled_at,
	};
}
