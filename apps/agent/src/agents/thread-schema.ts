export type SqlValue = string | number | null | ArrayBuffer;

/**
 * Runs one SQL statement with positional bindings and returns its rows.
 *
 * ThreadAgent passes Durable Object storage (`ctx.storage.sql.exec(...).toArray()`); tests pass node:sqlite.
 */
export type SqlRun = (
	query: string,
	...bindings: SqlValue[]
) => Record<string, SqlValue>[];

// Each entry is one schema version, applied in order and never edited once released: add a new entry instead.
// Statements are kept one per string because Durable Object storage binds parameters to the last statement only.
const MIGRATIONS: readonly (readonly string[])[] = [
	[
		`CREATE TABLE requests (
			id INTEGER PRIMARY KEY,
			repo TEXT NOT NULL CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			issue_number INTEGER CHECK (issue_number > 0),
			status TEXT NOT NULL CHECK (status IN ('planning', 'waiting', 'filed', 'cancelled')),
			delegate_all INTEGER NOT NULL DEFAULT 0 CHECK (delegate_all IN (0, 1)),
			requested_by_platform TEXT NOT NULL CHECK (requested_by_platform <> ''),
			requested_by_user_id TEXT NOT NULL CHECK (requested_by_user_id <> ''),
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		)`,
		// The planner keeps a question's ID across re-plans, so (request, question ID) identifies it and an answer
		// given before a re-plan stays attached.
		`CREATE TABLE questions (
			request_id INTEGER NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
			question_id TEXT NOT NULL CHECK (question_id <> ''),
			question TEXT NOT NULL,
			options TEXT NOT NULL CHECK (json_valid(options) AND json_type(options) = 'array'),
			recommended TEXT NOT NULL,
			answer_option TEXT,
			answer_text TEXT,
			answered_by_platform TEXT,
			answered_by_user_id TEXT,
			delegated INTEGER NOT NULL DEFAULT 0 CHECK (delegated IN (0, 1)),
			asked_at INTEGER NOT NULL,
			answered_at INTEGER,
			PRIMARY KEY (request_id, question_id),
			CHECK (
				(
					answered_at IS NULL
					AND answer_option IS NULL
					AND answer_text IS NULL
					AND answered_by_platform IS NULL
					AND answered_by_user_id IS NULL
					AND delegated = 0
				)
				OR (
					answered_at IS NOT NULL
					AND answered_by_platform IS NOT NULL
					AND answered_by_user_id IS NOT NULL
					AND (answer_option IS NULL) <> (answer_text IS NULL)
					AND (delegated = 0 OR answer_option IS NOT NULL)
				)
			)
		)`,
		// A table CHECK would also fire when a re-plan replaces `recommended` under a kept answer, so the
		// delegated answer is matched against the recommendation only when the answer itself is written.
		`CREATE TRIGGER questions_delegated_insert BEFORE INSERT ON questions
		WHEN NEW.delegated = 1 AND NEW.answer_option IS NOT NEW.recommended
		BEGIN
			SELECT RAISE(ABORT, 'CHECK failed: a delegated answer must be the recommended option');
		END`,
		`CREATE TRIGGER questions_delegated_update BEFORE UPDATE OF answer_option, delegated ON questions
		WHEN NEW.delegated = 1 AND NEW.answer_option IS NOT NEW.recommended
		BEGIN
			SELECT RAISE(ABORT, 'CHECK failed: a delegated answer must be the recommended option');
		END`,
		"CREATE INDEX questions_unanswered ON questions (request_id) WHERE answered_at IS NULL",
	],
	[
		// The card lists questions in the planner's latest order, which a re-plan may change while the rows (and
		// their rowids) are kept for the answers.
		"ALTER TABLE questions ADD COLUMN position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0)",
	],
	[
		// A free-text answer arrives as a post, not on the card, so the card to redraw has to be found by request.
		"ALTER TABLE requests ADD COLUMN card_message_id TEXT CHECK (card_message_id <> '')",
	],
	[
		"ALTER TABLE questions ADD COLUMN reminders_sent INTEGER NOT NULL DEFAULT 0 CHECK (reminders_sent >= 0)",
		// One row per run that asked: a notification delivered twice must not show a second card.
		`CREATE TABLE decisions (
			id INTEGER PRIMARY KEY,
			request_id INTEGER NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
			repo TEXT NOT NULL CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			issue_number INTEGER NOT NULL CHECK (issue_number > 0),
			pr_number INTEGER CHECK (pr_number > 0),
			run_id TEXT NOT NULL UNIQUE CHECK (run_id <> ''),
			reason TEXT NOT NULL,
			options TEXT NOT NULL CHECK (json_valid(options) AND json_type(options) = 'array'),
			recommended TEXT,
			resume_label TEXT NOT NULL CHECK (resume_label <> ''),
			chosen TEXT,
			custom_text TEXT,
			decided_by_platform TEXT,
			decided_by_user_id TEXT,
			delegated INTEGER NOT NULL DEFAULT 0 CHECK (delegated IN (0, 1)),
			asked_at INTEGER NOT NULL,
			decided_at INTEGER,
			card_message_id TEXT CHECK (card_message_id <> ''),
			reminders_sent INTEGER NOT NULL DEFAULT 0 CHECK (reminders_sent >= 0),
			CHECK (
				(
					decided_at IS NULL
					AND chosen IS NULL
					AND custom_text IS NULL
					AND decided_by_platform IS NULL
					AND decided_by_user_id IS NULL
					AND delegated = 0
				)
				OR (
					decided_at IS NOT NULL
					AND decided_by_platform IS NOT NULL
					AND decided_by_user_id IS NOT NULL
					AND (chosen IS NULL) <> (custom_text IS NULL)
					AND (delegated = 0 OR (recommended IS NOT NULL AND chosen IS recommended))
				)
			)
		)`,
		"CREATE INDEX decisions_undecided ON decisions (request_id) WHERE decided_at IS NULL",
	],
	[
		// `resuming` is claimed before GitHub is called, so two presses of 「送り直す」 post the comment once; a
		// comment already posted is not posted again when only the relabelling failed.
		`ALTER TABLE decisions ADD COLUMN resume_state TEXT NOT NULL DEFAULT 'pending'
			CHECK (resume_state IN ('pending', 'resuming', 'failed', 'resumed') AND (resume_state = 'pending' OR decided_at IS NOT NULL))`,
		"ALTER TABLE decisions ADD COLUMN comment_url TEXT CHECK (comment_url IS NULL OR (comment_url <> '' AND decided_at IS NOT NULL))",
	],
	[
		"ALTER TABLE decisions ADD COLUMN origin TEXT NOT NULL DEFAULT 'issue-worker' CHECK (origin IN ('issue-worker', 'ci-gate'))",
		// CI Gate's result names only the PR, so the label that resumes the worker on its issue is kept from the
		// issue-worker results. run_id is GitHub's run ID, which grows with time, so a late older result can be
		// told apart and dropped.
		`CREATE TABLE worker_labels (
			repo TEXT NOT NULL CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			issue_number INTEGER NOT NULL CHECK (issue_number > 0),
			label TEXT NOT NULL CHECK (label <> ''),
			run_id TEXT NOT NULL CHECK (run_id <> '' AND run_id NOT GLOB '*[^0-9]*'),
			noted_at INTEGER NOT NULL,
			PRIMARY KEY (repo, issue_number)
		)`,
	],
];

/** The schema version that {@link migrateThreadSchema} brings a thread's database to. */
export const THREAD_SCHEMA_VERSION = MIGRATIONS.length;

/**
 * Brings a thread Agent's SQLite database up to {@link THREAD_SCHEMA_VERSION}.
 *
 * Tables:
 * - `requests`: one row per request made in the thread — repo, parent issue, status
 *   (`planning` / `waiting` / `filed` / `cancelled`), whether everything is delegated, who asked, and the chat
 *   message ID of its latest question card.
 * - `questions`: the planner's open points for a request — options (JSON), recommendation, position in the
 *   planner's latest result, the answer: the chosen option or free text, who answered, and whether they
 *   left it to the agent; and how many reminders were sent for it.
 * - `decisions`: the `needs_decision` asks of issue-worker runs and the agent's asks for CI Gate runs that gave
 *   up their autofix, one per run — which of the two (`origin`), the issue and PR, reason, options (JSON),
 *   recommendation if any, the label that resumes the worker, the answer in the same form as a question's
 *   (`chosen` / `custom_text`), the chat message ID of its card, and how many reminders were sent; once
 *   decided, how far handing the answer back to GitHub got (`resume_state`: `pending` → `resuming` →
 *   `resumed` or `failed`) and the URL of the comment that wrote it down.
 * - `worker_labels`: per issue, the label that started issue-worker in its latest run, and that run's ID.
 *
 * Idempotent: versions already applied are skipped, so it is called on every start. The caller must run it
 * inside one transaction so that a failed version leaves nothing half-applied.
 *
 * @param run Executes one statement; see {@link SqlRun}.
 * @returns The version the database was at before the call.
 * @throws If the database is at a newer version than this code knows, which means a rollback of the Worker.
 */
export function migrateThreadSchema(run: SqlRun): number {
	run(
		"CREATE TABLE IF NOT EXISTS thread_schema_version (version INTEGER NOT NULL)",
	);
	const [row] = run("SELECT version FROM thread_schema_version");
	const current = row === undefined ? 0 : Number(row.version);
	if (current > MIGRATIONS.length) {
		throw new Error(
			`thread schema is at version ${current}, newer than the ${MIGRATIONS.length} this Worker knows`,
		);
	}
	for (const statements of MIGRATIONS.slice(current)) {
		for (const statement of statements) {
			run(statement);
		}
	}
	if (row === undefined) {
		run(
			"INSERT INTO thread_schema_version (version) VALUES (?)",
			MIGRATIONS.length,
		);
	} else if (current < MIGRATIONS.length) {
		run("UPDATE thread_schema_version SET version = ?", MIGRATIONS.length);
	}
	return current;
}
