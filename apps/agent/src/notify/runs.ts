import type {
	RepoName,
	RunLedger,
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
}

const COLUMNS =
	"id, repo, issue_number, workflow, run_id, status, labeled_at, started_at, finished_at, display_title, run_attempt, conclusion";

/**
 * {@link RunLedger} over D1's `runs` (migrations/0002_runs.sql, 0003_runs_workflow_run.sql).
 *
 * Several Worker requests may write the same run at once (a retried notification), so every statement is
 * guarded to be a no-op when another one got there first, and the row is then read back by its run ID.
 */
export class D1RunLedger implements RunLedger {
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
				DO UPDATE SET labeled_at = excluded.labeled_at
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

	async start(input: {
		repo: RepoName;
		issueNumber: number;
		workflow: RunWorkflow;
		runId: string;
	}): Promise<RunRecord> {
		const now = this.#now();
		const claimed = await this.#claimExpected(input, "running", now);
		if (claimed !== null) {
			return claimed;
		}
		const inserted = await this.#db
			.prepare(
				`INSERT INTO runs (repo, issue_number, workflow, run_id, status, started_at)
				VALUES (?1, ?2, ?3, ?4, 'running', ?5)
				ON CONFLICT DO NOTHING
				RETURNING ${COLUMNS}`,
			)
			.bind(input.repo, input.issueNumber, input.workflow, input.runId, now)
			.first<RunRow>();
		return inserted !== null ? toRecord(inserted) : this.#byRunId(input.runId);
	}

	async finish(input: {
		repo: RepoName;
		issueNumber: number;
		workflow: RunWorkflow;
		runId: string;
	}): Promise<RunRecord> {
		const now = this.#now();
		const started = await this.#db
			.prepare(
				`UPDATE runs SET status = 'finished', finished_at = ?2
				WHERE run_id = ?1 AND status = 'running'
				RETURNING ${COLUMNS}`,
			)
			.bind(input.runId, now)
			.first<RunRow>();
		if (started !== null) {
			return toRecord(started);
		}
		const claimed = await this.#claimExpected(input, "finished", now);
		if (claimed !== null) {
			return claimed;
		}
		const inserted = await this.#db
			.prepare(
				`INSERT INTO runs (repo, issue_number, workflow, run_id, status, finished_at)
				VALUES (?1, ?2, ?3, ?4, 'finished', ?5)
				ON CONFLICT DO NOTHING
				RETURNING ${COLUMNS}`,
			)
			.bind(input.repo, input.issueNumber, input.workflow, input.runId, now)
			.first<RunRow>();
		return inserted !== null ? toRecord(inserted) : this.#byRunId(input.runId);
	}

	async active(): Promise<RunRecord[]> {
		// Spelled as the partial index runs_active's condition so that the index is used.
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM runs WHERE status <> 'finished' ORDER BY id`,
			)
			.all<RunRow>();
		return results.map(toRecord);
	}

	async activeCount(): Promise<number> {
		const count = await this.#db
			.prepare("SELECT COUNT(*) AS count FROM runs WHERE status <> 'finished'")
			.first<number>("count");
		return count ?? 0;
	}

	/**
	 * Gives the issue's `expected` row for the workflow the run ID and `status`. Does nothing when the run ID is
	 * already recorded: that row is the run, and the `expected` one waits for a later run.
	 */
	async #claimExpected(
		input: {
			repo: RepoName;
			issueNumber: number;
			workflow: RunWorkflow;
			runId: string;
		},
		status: Exclude<RunStatus, "expected">,
		now: number,
	): Promise<RunRecord | null> {
		const row = await this.#db
			.prepare(
				`UPDATE runs SET
					status = ?5,
					run_id = ?4,
					started_at = CASE WHEN ?5 = 'running' THEN ?6 END,
					finished_at = CASE WHEN ?5 = 'finished' THEN ?6 END
				WHERE repo = ?1 AND issue_number = ?2 AND workflow = ?3 AND status = 'expected'
					AND NOT EXISTS (SELECT 1 FROM runs WHERE run_id = ?4)
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.repo,
				input.issueNumber,
				input.workflow,
				input.runId,
				status,
				now,
			)
			.first<RunRow>();
		return row === null ? null : toRecord(row);
	}

	async #byRunId(runId: string): Promise<RunRecord> {
		const row = await this.#db
			.prepare(`SELECT ${COLUMNS} FROM runs WHERE run_id = ?1`)
			.bind(runId)
			.first<RunRow>();
		if (row === null) {
			throw new Error(`runs: run ${runId} was neither written nor found`);
		}
		return toRecord(row);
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
	};
}
