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
		// One row per parent issue, so that a second notification of the last child's merge (a retried step, or
		// the reconciliation finding the same close) offers nothing more.
		// `completed_by` is set from the press that claims the handover (`closing`), and stays NULL for a request
		// whose parent issue closed by itself, which nobody had to confirm.
		`CREATE TABLE handovers (
			id INTEGER PRIMARY KEY,
			repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			parent_issue_number INTEGER NOT NULL CHECK (parent_issue_number > 0),
			manual_issue_number INTEGER CHECK (manual_issue_number > 0),
			status TEXT NOT NULL CHECK (status IN ('offered', 'closing', 'completed')),
			offered_at INTEGER NOT NULL,
			card_message_id TEXT CHECK (card_message_id <> ''),
			completed_by_platform TEXT,
			completed_by_user_id TEXT,
			completed_at INTEGER,
			UNIQUE (repo, parent_issue_number),
			CHECK (manual_issue_number IS NOT parent_issue_number),
			CHECK ((completed_by_platform IS NULL) = (completed_by_user_id IS NULL)),
			CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
			CHECK (status <> 'offered' OR completed_by_platform IS NULL),
			CHECK (status <> 'closing' OR completed_by_platform IS NOT NULL)
		)`,
	],
	[
		// A run's result (post-json) and its `workflow_run.completed` arrive in either order, and the result does not
		// carry the run attempt. `outcome` is NULL while only a completion without anything to report has arrived,
		// and `run_attempt` is NULL while only the result has, so that whichever comes second is matched to it.
		`CREATE TABLE run_reports (
			repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			run_id TEXT NOT NULL CHECK (run_id <> ''),
			outcome TEXT CHECK (outcome IN ('pull_request', 'decision', 'failed')),
			run_attempt INTEGER CHECK (run_attempt > 0),
			reported_at INTEGER NOT NULL,
			PRIMARY KEY (repo, run_id),
			CHECK (outcome IS NOT NULL OR run_attempt IS NOT NULL)
		)`,
		// A PR that closes several issues of the thread is delivered once per issue, and GitHub redelivers.
		`CREATE TABLE merge_reports (
			repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			pr_number INTEGER NOT NULL CHECK (pr_number > 0),
			reported_at INTEGER NOT NULL,
			PRIMARY KEY (repo, pr_number)
		)`,
		// The App also labels an issue when the planner files it and when a decision resumes the worker; a row here
		// marks an issue whose readiness is told already or that has had a run, so later labels say nothing.
		`CREATE TABLE ready_reports (
			repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			issue_number INTEGER NOT NULL CHECK (issue_number > 0),
			announced INTEGER NOT NULL CHECK (announced IN (0, 1)),
			reported_at INTEGER NOT NULL,
			PRIMARY KEY (repo, issue_number)
		)`,
	],
	[
		// A CI Gate's result is delivered once per issue the PR closes. `issue_number` is the first issue it reached,
		// so that a later result of the same run for another issue is that fan-out, while one for the same issue is a
		// re-run's.
		`CREATE TABLE ci_gate_reports (
			repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			run_id TEXT NOT NULL CHECK (run_id <> ''),
			issue_number INTEGER NOT NULL CHECK (issue_number > 0),
			reported_at INTEGER NOT NULL,
			PRIMARY KEY (repo, run_id)
		)`,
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
	[
		// Scheduled reminders live in the Agent's own table and cannot be cancelled one by one, so a pause is kept
		// on the request and each reminder reads it when it wakes up.
		"ALTER TABLE requests ADD COLUMN reminders_paused_at INTEGER",
		"ALTER TABLE requests ADD COLUMN reminders_paused_until INTEGER CHECK (reminders_paused_until IS NULL OR reminders_paused_at IS NOT NULL)",
	],
	[
		// SQLite cannot change a CHECK constraint in place, and rebuilding the table would have to restate every
		// constraint of it; a column whose constraint is its own can be dropped, so the column is swapped instead.
		"ALTER TABLE decisions ADD COLUMN origin_next TEXT NOT NULL DEFAULT 'issue-worker' CHECK (origin_next IN ('issue-worker', 'ci-gate', 'no-change', 'stuck-pr'))",
		"UPDATE decisions SET origin_next = origin",
		"ALTER TABLE decisions DROP COLUMN origin",
		"ALTER TABLE decisions RENAME COLUMN origin_next TO origin",
	],
	[
		// The issue-worker result that names the pages to shoot and the PR's preview deployment arrive in either
		// order, so the row is created by whichever comes first: `paths` is NULL until the result has arrived, and
		// `sha` until a deployment has.
		`CREATE TABLE previews (
			repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			pr_number INTEGER NOT NULL CHECK (pr_number > 0),
			paths TEXT CHECK (paths IS NULL OR (json_valid(paths) AND json_type(paths) = 'array')),
			sha TEXT CHECK (sha IS NULL OR (sha <> '' AND sha NOT GLOB '*[^0-9a-f]*')),
			environment_url TEXT CHECK (environment_url IS NULL OR environment_url <> ''),
			updated_at INTEGER NOT NULL,
			PRIMARY KEY (repo, pr_number),
			CHECK ((sha IS NULL) = (environment_url IS NULL)),
			CHECK (paths IS NOT NULL OR sha IS NOT NULL)
		)`,
		// Kept apart from `previews`, which holds only the latest deployment, so that a commit shot once is never
		// shot again, even after another commit's deployment came in between.
		`CREATE TABLE preview_shots (
			repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			pr_number INTEGER NOT NULL CHECK (pr_number > 0),
			sha TEXT NOT NULL CHECK (sha <> '' AND sha NOT GLOB '*[^0-9a-f]*'),
			shot_at INTEGER NOT NULL,
			PRIMARY KEY (repo, pr_number, sha)
		)`,
	],
	[
		`CREATE TABLE exchanges (
			id INTEGER PRIMARY KEY,
			role TEXT NOT NULL CHECK (role IN ('user', 'agent')),
			platform TEXT,
			user_id TEXT,
			text TEXT NOT NULL CHECK (text <> ''),
			at INTEGER NOT NULL,
			CHECK (
				(role = 'user' AND platform <> '' AND user_id <> '')
				OR (role = 'agent' AND platform IS NULL AND user_id IS NULL)
			)
		)`,
	],
	[
		// The request still open when the post was made, which the post belongs to (an answer to its question, a
		// word about it); NULL for a post made while no request was open.
		"ALTER TABLE exchanges ADD COLUMN request_id INTEGER",
	],
	[
		// A slot that changed before approval is prepared again as a new errand booking, which takes over the old
		// one's card; the old row is kept as `replaced` so that a press on the card drawn before finds its successor.
		`CREATE TABLE bookings (
			booking_id TEXT PRIMARY KEY CHECK (booking_id <> ''),
			requested_by_platform TEXT NOT NULL CHECK (requested_by_platform <> ''),
			requested_by_user_id TEXT NOT NULL CHECK (requested_by_user_id <> ''),
			card_message_id TEXT CHECK (card_message_id IS NULL OR card_message_id <> ''),
			status TEXT NOT NULL CHECK (status IN ('awaiting_approval', 'confirming', 'cancelling', 'awaiting_code', 'booked', 'handed_off', 'failed', 'cancelled', 'replaced')),
			venue TEXT NOT NULL CHECK (venue <> ''),
			details TEXT NOT NULL CHECK (json_valid(details) AND json_type(details) = 'object'),
			screenshot_url TEXT,
			notice TEXT,
			confirmation_number TEXT,
			reason TEXT,
			handoff_reason TEXT CHECK (handoff_reason IS NULL OR handoff_reason IN ('captcha', 'payment', 'login', 'phone_only', 'unsupported_site')),
			handoff_url TEXT,
			code_channel TEXT CHECK (code_channel IS NULL OR code_channel IN ('sms', 'email')),
			code_destination TEXT,
			mail_check TEXT CHECK (mail_check IS NULL OR mail_check IN ('matched', 'not_found', 'unavailable', 'failed')),
			calendar_state TEXT CHECK (calendar_state IS NULL OR calendar_state IN ('added', 'unavailable', 'failed')),
			calendar_event_id TEXT,
			calendar_url TEXT,
			replaced_by TEXT REFERENCES bookings (booking_id),
			pressed_at INTEGER,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			CHECK (status <> 'handed_off' OR (handoff_reason IS NOT NULL AND handoff_url IS NOT NULL)),
			CHECK ((code_channel IS NULL) = (code_destination IS NULL)),
			CHECK (status <> 'failed' OR reason IS NOT NULL),
			CHECK ((status = 'replaced') = (replaced_by IS NOT NULL)),
			CHECK ((calendar_state = 'added') = (calendar_event_id IS NOT NULL))
		)`,
	],
	[
		// A card's reminders are each scheduled apart, so without a row per card every one of them that wakes during
		// the requester's absence would be pushed back again.
		`CREATE TABLE reminder_deferrals (
			card TEXT PRIMARY KEY CHECK (card <> ''),
			deferred_to INTEGER NOT NULL,
			deferred_at INTEGER NOT NULL
		)`,
	],
	[
		// Slack puts an `action_token` only on the events of posts that mention the app, so a reply in the thread
		// without a mention searches with the one its author's last mention carried.
		`CREATE TABLE slack_action_tokens (
			user_id TEXT PRIMARY KEY CHECK (user_id <> ''),
			token TEXT NOT NULL CHECK (token <> ''),
			received_at INTEGER NOT NULL
		)`,
	],
	[
		`CREATE TABLE image_requests (
			id INTEGER PRIMARY KEY,
			image_use TEXT NOT NULL CHECK (image_use <> ''),
			description TEXT NOT NULL CHECK (description <> ''),
			aspect TEXT CHECK (aspect IN ('square', 'portrait', 'landscape')),
			purpose TEXT CHECK (purpose <> ''),
			status TEXT NOT NULL CHECK (status IN ('awaiting_purpose', 'drawing', 'drawn', 'failed')),
			requested_by_platform TEXT NOT NULL CHECK (requested_by_platform <> ''),
			requested_by_user_id TEXT NOT NULL CHECK (requested_by_user_id <> ''),
			card_message_id TEXT,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			CHECK ((status = 'awaiting_purpose') = (purpose IS NULL))
		)`,
	],
	[
		// SQLite cannot drop a column's constraints, so the table is copied into one without them.
		`CREATE TABLE image_requests_new (
			id INTEGER PRIMARY KEY,
			image_use TEXT CHECK (image_use <> ''),
			description TEXT CHECK (description <> ''),
			aspect TEXT CHECK (aspect IN ('square', 'portrait', 'landscape')),
			purpose TEXT CHECK (purpose <> ''),
			status TEXT NOT NULL CHECK (status IN ('awaiting_details', 'drawing', 'drawn', 'failed')),
			requested_by_platform TEXT NOT NULL CHECK (requested_by_platform <> ''),
			requested_by_user_id TEXT NOT NULL CHECK (requested_by_user_id <> ''),
			card_message_id TEXT,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			CHECK (status = 'awaiting_details' OR (image_use IS NOT NULL AND description IS NOT NULL))
		)`,
		`INSERT INTO image_requests_new (id, image_use, description, aspect, purpose, status, requested_by_platform, requested_by_user_id, card_message_id, created_at, updated_at)
		SELECT id, image_use, description, aspect, purpose,
			CASE status WHEN 'awaiting_purpose' THEN 'awaiting_details' ELSE status END,
			requested_by_platform, requested_by_user_id, card_message_id, created_at, updated_at
		FROM image_requests`,
		"DROP TABLE image_requests",
		"ALTER TABLE image_requests_new RENAME TO image_requests",
	],
	[
		`CREATE TABLE thread_locale (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			locale TEXT NOT NULL CHECK (locale IN ('ja', 'en'))
		)`,
		// A thread that had a turn or a request before languages were told apart has been shown Japanese, and its
		// later posts must not switch it.
		`INSERT INTO thread_locale (id, locale)
		SELECT 1, 'ja'
		WHERE EXISTS (SELECT 1 FROM requests) OR EXISTS (SELECT 1 FROM exchanges)`,
	],
	[
		"ALTER TABLE image_requests ADD COLUMN image_references TEXT NOT NULL DEFAULT '[]'",
		`CREATE TABLE thread_images (
			id INTEGER PRIMARY KEY,
			name TEXT NOT NULL,
			mime_type TEXT NOT NULL CHECK (mime_type <> ''),
			size INTEGER,
			url TEXT NOT NULL,
			file_id TEXT NOT NULL,
			message_id TEXT,
			image_use TEXT CHECK (image_use <> ''),
			caption TEXT,
			at INTEGER NOT NULL,
			UNIQUE (url, file_id),
			CHECK (url <> '' OR file_id <> '')
		)`,
	],
	[
		"ALTER TABLE image_requests ADD COLUMN offered_images TEXT NOT NULL DEFAULT '[]'",
	],
	["DROP TABLE ready_reports"],
	[
		// A recurring rule is not handed to the Agents SDK's cron, which runs in UTC and knows no holidays: each send
		// works out the next time in the zone of who asked and schedules it once, so `next_at` and `schedule_id` follow that schedule.
		`CREATE TABLE notices (
			id INTEGER PRIMARY KEY,
			created_by_platform TEXT NOT NULL CHECK (created_by_platform <> ''),
			created_by_user_id TEXT NOT NULL CHECK (created_by_user_id <> ''),
			text TEXT NOT NULL CHECK (text <> ''),
			destination TEXT NOT NULL CHECK (destination IN ('thread', 'channel')),
			once_at INTEGER,
			rule TEXT CHECK (rule IS NULL OR rule <> ''),
			next_at INTEGER,
			schedule_id TEXT CHECK (schedule_id IS NULL OR schedule_id <> ''),
			cancelled_at INTEGER,
			created_at INTEGER NOT NULL,
			CHECK ((once_at IS NULL) <> (rule IS NULL)),
			CHECK (schedule_id IS NULL OR next_at IS NOT NULL)
		)`,
		"CREATE INDEX notices_pending ON notices (next_at) WHERE next_at IS NOT NULL AND cancelled_at IS NULL",
		`CREATE TABLE meeting_proposals (
			id INTEGER PRIMARY KEY,
			requested_by_platform TEXT NOT NULL CHECK (requested_by_platform <> ''),
			requested_by_user_id TEXT NOT NULL CHECK (requested_by_user_id <> ''),
			title TEXT NOT NULL CHECK (title <> ''),
			duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
			attendees TEXT NOT NULL CHECK (json_valid(attendees) AND json_type(attendees) = 'array'),
			candidates TEXT NOT NULL CHECK (json_valid(candidates) AND json_type(candidates) = 'array'),
			card_message_id TEXT CHECK (card_message_id IS NULL OR card_message_id <> ''),
			status TEXT NOT NULL CHECK (status IN ('proposed', 'scheduled', 'cancelled')),
			calendar_event_id TEXT CHECK (calendar_event_id IS NULL OR calendar_event_id <> ''),
			calendar_url TEXT CHECK (calendar_url IS NULL OR calendar_url <> ''),
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			CHECK ((status = 'scheduled') = (calendar_event_id IS NOT NULL)),
			CHECK (calendar_url IS NULL OR calendar_event_id IS NOT NULL)
		)`,
	],
	[
		// SQLite checks an added column's CHECK against the rows already there, which hold the default, so the default
		// has to pass it and the rows are filled in afterwards.
		"ALTER TABLE notices ADD COLUMN recipients TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(recipients) AND json_type(recipients) = 'array')",
		`UPDATE notices SET recipients = json_array(json_object('platform', created_by_platform, 'userId', created_by_user_id))`,
	],
	[
		"ALTER TABLE meeting_proposals ADD COLUMN minutes_doc INTEGER NOT NULL DEFAULT 0 CHECK (minutes_doc IN (0, 1))",
		"ALTER TABLE meeting_proposals ADD COLUMN minutes_url TEXT CHECK (minutes_url IS NULL OR minutes_url <> '')",
		"ALTER TABLE meeting_proposals ADD COLUMN minutes_start INTEGER CHECK (minutes_start IS NULL OR minutes_url IS NOT NULL)",
		"ALTER TABLE meeting_proposals ADD COLUMN minutes_end INTEGER CHECK (minutes_end IS NULL OR minutes_url IS NOT NULL)",
		"ALTER TABLE meeting_proposals ADD COLUMN meet_url TEXT CHECK (meet_url IS NULL OR meet_url <> '')",
	],
	[
		// Rebuilding `requests` would drop it, and with foreign keys enforced (as in Durable Object storage) that
		// deletes the questions and decisions referring to it by ON DELETE CASCADE; a PRAGMA cannot turn them off
		// inside the migration's transaction. The column has no index, trigger or table CHECK on it, so it is
		// swapped instead.
		"ALTER TABLE requests ADD COLUMN status_next TEXT NOT NULL DEFAULT 'planning' CHECK (status_next IN ('held', 'planning', 'waiting', 'filed', 'cancelled'))",
		"UPDATE requests SET status_next = status",
		"ALTER TABLE requests DROP COLUMN status",
		"ALTER TABLE requests RENAME COLUMN status_next TO status",
	],
	[
		// The migration above may have run on deployed threads, so `held` is taken back by a new one rather than by
		// removing it; the column is swapped for the same reason as there. Nothing can start a `held` request any
		// more, so one left over is dropped as `cancelled`, which keeps the thread open to a new request.
		"ALTER TABLE requests ADD COLUMN status_next TEXT NOT NULL DEFAULT 'planning' CHECK (status_next IN ('planning', 'waiting', 'filed', 'cancelled'))",
		"UPDATE requests SET status_next = CASE status WHEN 'held' THEN 'cancelled' ELSE status END",
		"ALTER TABLE requests DROP COLUMN status",
		"ALTER TABLE requests RENAME COLUMN status_next TO status",
	],
	[
		// A new event has no id until it is created, which is then kept in `event_id`; the other operations act on one.
		`CREATE TABLE calendar_changes (
			id INTEGER PRIMARY KEY,
			created_by_platform TEXT NOT NULL CHECK (created_by_platform <> ''),
			created_by_user_id TEXT NOT NULL CHECK (created_by_user_id <> ''),
			operation TEXT NOT NULL CHECK (operation IN ('create', 'update', 'delete', 'respond')),
			calendar_id TEXT NOT NULL CHECK (calendar_id <> ''),
			event_id TEXT CHECK (event_id IS NULL OR event_id <> ''),
			changes TEXT NOT NULL CHECK (json_valid(changes) AND json_type(changes) = 'object'),
			status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'cancelled', 'failed')),
			card_message_id TEXT CHECK (card_message_id IS NULL OR card_message_id <> ''),
			created_at INTEGER NOT NULL,
			decided_at INTEGER,
			CHECK (operation = 'create' OR event_id IS NOT NULL),
			CHECK ((status = 'pending') = (decided_at IS NULL))
		)`,
		"ALTER TABLE notices ADD COLUMN content TEXT NOT NULL DEFAULT 'text' CHECK (content IN ('text', 'agenda'))",
	],
	[
		// A re-run keeps its run ID and raises the attempt, and its `needs_decision` is a new ask. SQLite cannot drop
		// the column's UNIQUE in place, so the table is copied into one keyed by both; nothing refers to `decisions`.
		// `resuming_since` lets a decision left `resuming` by an evicted Durable Object be claimed again; the rows
		// already `resuming` count from when they were decided.
		`CREATE TABLE decisions_next (
			id INTEGER PRIMARY KEY,
			request_id INTEGER NOT NULL REFERENCES requests (id) ON DELETE CASCADE,
			repo TEXT NOT NULL CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
			issue_number INTEGER NOT NULL CHECK (issue_number > 0),
			pr_number INTEGER CHECK (pr_number > 0),
			run_id TEXT NOT NULL CHECK (run_id <> ''),
			run_attempt INTEGER NOT NULL DEFAULT 1 CHECK (run_attempt > 0),
			origin TEXT NOT NULL DEFAULT 'issue-worker' CHECK (origin IN ('issue-worker', 'ci-gate', 'no-change', 'stuck-pr')),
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
			resume_state TEXT NOT NULL DEFAULT 'pending'
				CHECK (resume_state IN ('pending', 'resuming', 'failed', 'resumed') AND (resume_state = 'pending' OR decided_at IS NOT NULL)),
			resuming_since INTEGER CHECK (resuming_since IS NULL OR decided_at IS NOT NULL),
			comment_url TEXT CHECK (comment_url IS NULL OR (comment_url <> '' AND decided_at IS NOT NULL)),
			UNIQUE (run_id, run_attempt),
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
		`INSERT INTO decisions_next (id, request_id, repo, issue_number, pr_number, run_id, run_attempt, origin, reason, options, recommended, resume_label, chosen, custom_text, decided_by_platform, decided_by_user_id, delegated, asked_at, decided_at, card_message_id, reminders_sent, resume_state, resuming_since, comment_url)
		SELECT id, request_id, repo, issue_number, pr_number, run_id, 1, origin, reason, options, recommended, resume_label, chosen, custom_text, decided_by_platform, decided_by_user_id, delegated, asked_at, decided_at, card_message_id, reminders_sent, resume_state,
			CASE resume_state WHEN 'resuming' THEN decided_at ELSE NULL END,
			comment_url
		FROM decisions`,
		"DROP TABLE decisions",
		"ALTER TABLE decisions_next RENAME TO decisions",
		"CREATE INDEX decisions_undecided ON decisions (request_id) WHERE decided_at IS NULL",
		// A failure after the answers' comment was posted leaves the request `waiting`; 「送り直す」 then only puts the
		// label back on. An answer recorded since clears it, as the comment no longer says what was answered.
		"ALTER TABLE requests ADD COLUMN answers_comment_url TEXT CHECK (answers_comment_url IS NULL OR answers_comment_url <> '')",
	],
	[
		"ALTER TABLE image_requests ADD COLUMN template TEXT CHECK (template <> '')",
		"ALTER TABLE image_requests ADD COLUMN template_description TEXT CHECK (template_description <> '')",
		"ALTER TABLE image_requests ADD COLUMN prompt TEXT CHECK (prompt <> '')",
		"ALTER TABLE image_requests ADD COLUMN draft TEXT CHECK (draft IS NULL OR json_valid(draft))",
	],
	[
		// The column is swapped as `decisions.origin` was: no index, trigger or table CHECK reads `content`.
		"ALTER TABLE notices ADD COLUMN content_next TEXT NOT NULL DEFAULT 'text' CHECK (content_next IN ('text', 'agenda', 'prompt'))",
		"UPDATE notices SET content_next = content",
		"ALTER TABLE notices DROP COLUMN content",
		"ALTER TABLE notices RENAME COLUMN content_next TO content",
		// `agenda` skips holidays by itself, so the rows already there keep sending as they did with 0.
		"ALTER TABLE notices ADD COLUMN skip_holidays INTEGER NOT NULL DEFAULT 0 CHECK (skip_holidays IN (0, 1))",
		"ALTER TABLE notices ADD COLUMN last_result TEXT CHECK (last_result IS NULL OR last_result <> '')",
		"ALTER TABLE notices ADD COLUMN last_run_at INTEGER",
		// A result whose post failed is kept apart from `last_result`, so that the next run compares with what it
		// found rather than with what reached the thread, and the post is retried without running the prompt again.
		"ALTER TABLE notices ADD COLUMN unposted_results TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(unposted_results) AND json_type(unposted_results) = 'array')",
		`CREATE TABLE research_requests (
			id INTEGER PRIMARY KEY,
			requested_by_platform TEXT NOT NULL CHECK (requested_by_platform <> ''),
			requested_by_user_id TEXT NOT NULL CHECK (requested_by_user_id <> ''),
			topic TEXT NOT NULL CHECK (topic <> ''),
			status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'cancelled')),
			card_message_id TEXT CHECK (card_message_id IS NULL OR card_message_id <> ''),
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			finished_at INTEGER,
			CHECK ((status = 'running') = (finished_at IS NULL))
		)`,
		// Each question is answered on its own, so a question that failed or is still running does not hold back the
		// answers already found when the request is told.
		`CREATE TABLE research_questions (
			request_id INTEGER NOT NULL REFERENCES research_requests (id) ON DELETE CASCADE,
			position INTEGER NOT NULL CHECK (position >= 0),
			question TEXT NOT NULL CHECK (question <> ''),
			status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'answered', 'failed')),
			answer TEXT CHECK (answer IS NULL OR answer <> ''),
			sources TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sources) AND json_type(sources) = 'array'),
			error TEXT,
			updated_at INTEGER NOT NULL,
			PRIMARY KEY (request_id, position),
			CHECK ((status = 'answered') = (answer IS NOT NULL)),
			CHECK (status = 'failed' OR error IS NULL)
		)`,
	],
	[
		// Everything recorded before a user could choose a time zone was read and shown in JST.
		"ALTER TABLE notices ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'Asia/Tokyo' CHECK (time_zone <> '')",
		"ALTER TABLE meeting_proposals ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'Asia/Tokyo' CHECK (time_zone <> '')",
	],
	[
		// The column is swapped as `decisions.origin` was: no index, trigger or table CHECK reads `content`.
		"ALTER TABLE notices ADD COLUMN content_next TEXT NOT NULL DEFAULT 'text' CHECK (content_next IN ('text', 'agenda', 'prompt', 'weekly_report'))",
		"UPDATE notices SET content_next = content",
		"ALTER TABLE notices DROP COLUMN content",
		"ALTER TABLE notices RENAME COLUMN content_next TO content",
		"ALTER TABLE notices ADD COLUMN channels TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(channels) AND json_type(channels) = 'array')",
		// The agendas already set keep posting what they did: none of them was asked for the prep.
		"ALTER TABLE notices ADD COLUMN meeting_prep INTEGER NOT NULL DEFAULT 0 CHECK (meeting_prep IN (0, 1))",
		// The prep is written from minutes only a meeting's attendees may read, so it is kept here to be shown to its
		// owner alone when they press its button, rather than posted to the thread.
		`CREATE TABLE meeting_prep_notes (
			id INTEGER PRIMARY KEY,
			notice_id INTEGER NOT NULL REFERENCES notices (id) ON DELETE CASCADE,
			owner_platform TEXT NOT NULL CHECK (owner_platform <> ''),
			owner_user_id TEXT NOT NULL CHECK (owner_user_id <> ''),
			title TEXT NOT NULL,
			body TEXT NOT NULL CHECK (body <> ''),
			created_at INTEGER NOT NULL
		)`,
		"CREATE INDEX meeting_prep_notes_created ON meeting_prep_notes (created_at)",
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
 *   message ID of its latest question card; while its reminders are paused, since when and until when
 *   (`reminders_paused_until` is NULL for a pause without an end); and the URL of the comment that posted its
 *   current answers while restarting the planner after it is not done yet (`answers_comment_url`).
 * - `questions`: the planner's open points for a request — options (JSON), recommendation, position in the
 *   planner's latest result, the answer: the chosen option or free text, who answered, and whether they
 *   left it to the agent; and how many reminders were sent for it.
 * - `decisions`: the `needs_decision` asks of issue-worker runs, and the agent's asks for CI Gate runs that gave
 *   up their autofix, for worker runs that changed nothing and for PRs CI Gate left for a person, one per run
 *   attempt (`run_id`, `run_attempt`) — which of these (`origin`), the issue and PR, reason, options (JSON),
 *   recommendation if any, the label that resumes the worker, the answer in the same form as a question's
 *   (`chosen` / `custom_text`), the chat message ID of its card, and how many reminders were sent; once
 *   decided, how far handing the answer back to GitHub got (`resume_state`: `pending` → `resuming` →
 *   `resumed` or `failed`), when it last became `resuming` (`resuming_since`), and the URL of the comment that
 *   wrote it down.
 * - `handovers`: the completion handed to the user once a parent issue's children (other than the manual one)
 *   are all closed, one per parent issue — the manual issue, status (`offered` / `closing` / `completed`), the
 *   chat message ID of its card, and who completed it and when.
 * - `run_reports`: what the thread told of a planner, issue-worker or CI Gate run, one per run — the outcome
 *   (`pull_request` / `decision` / `failed`, or NULL while nothing was told) and the attempt it belongs to.
 * - `merge_reports`: the pull requests whose merge the thread told, one per PR.
 * - `ci_gate_reports`: the first issue each CI Gate run's failure was told for, one per run.
 * - `worker_labels`: per issue, the label that started issue-worker in its latest run, and that run's ID.
 * - `previews`: per pull request, the pages its issue-worker result asked to shoot (`paths`, a JSON array of
 *   paths) and its latest preview deployment (`sha` and `environment_url`); either is NULL until it arrives.
 * - `preview_shots`: the commits of each pull request whose preview has been shot, one per commit.
 * - `exchanges`: the thread's posts answered by the conversation and the agent's replies to them, in order —
 *   who wrote each (`role` `user` with the author, or `agent`), its text and when, and the request open at the time
 *   (`request_id`) if any.
 * - `bookings`: one row per booking errand prepared in the thread — errand's booking ID, who asked, the chat
 *   message ID of its card, the status (see `BookingStatus`), what the card shows, and, once booked, the booking
 *   number and what came of the confirmation mail and the calendar event.
 * - `reminder_deferrals`: the cards whose reminder was pushed back because the requester was away, one per card
 *   (`questions:<request ID>:<card message ID>` or `decision:<decision ID>`), and until when.
 * - `slack_action_tokens`: per Slack user, the action_token of their latest post in the thread that mentioned the
 *   agent, and when it was received.
 * - `image_requests`: the images `generate_image` was asked for without all that drawing needs — the use, the purpose (of requests made while images had one) and the
 *   description, each NULL until known, the shape asked for, the image template it is drawn with and that template's description when the details were completed, the prompt the requester approved, the details whose prompt they are shown before approving it (`draft`, JSON), the reference images and the other images of its posts (JSON), who asked, the chat message ID of its card, and the
 *   status (see `ImageRequestStatus`).
 * - `thread_images`: the images posted to the thread that a drawing may refer to, by its users or by `generate_image`
 *   (which then has its use and description) — where the file is read again from, and when it was posted.
 * - `thread_locale`: the language the thread's cards and notices are shown in (`ja` / `en`), at most one row; none
 *   until it is decided.
 * - `notices`: the reminders the thread's users asked for — who asked, whom it mentions (`recipients`, a JSON array of
 *   `ChatUser`; who asked, for the ones made before it could be chosen), the text, where it goes (`thread`, or the
 *   channel the thread's channel is bound as: `channel`), either one time (`once_at`, Unix ms) or a recurring rule
 *   (`rule`, a five-field cron in `time_zone`, the zone of who asked when they did), the next time it is sent and the ID of the Agent's schedule for it (both
 *   NULL once nothing is left to send), when it was cancelled and created, and what it sends (`content`: the text
 *   itself, `text`; the day's agenda read from the calendar of who asked, `agenda`; what running `text` as a
 *   prompt finds, `prompt`; or the draft of the weekly report of who asked, `weekly_report`); whether a send falling
 *   on a Japanese holiday is skipped (`skip_holidays`, 0 or 1; 0 sends it); for a `prompt`, the latest run's result
 *   and when it ran (`last_result` / `last_run_at`, NULL until it ran or when it found nothing to tell); the results
 *   whose post failed, oldest first, waiting to be posted again (`unposted_results`, a JSON array of strings); for a
 *   `weekly_report`, the public channels whose posts by who asked it is written from (`channels`, a JSON array of
 *   channels as given: IDs, mentions or names); and for an `agenda`, whether it offers the prep of the day's meetings (`meeting_prep`, 0 or 1).
 * - `meeting_prep_notes`: the prep of a meeting a morning agenda with `meeting_prep` wrote — the agenda (`notice_id`),
 *   whose it is (`owner_platform` / `owner_user_id`, who set the agenda), the meeting's title, the prep as Markdown
 *   (`body`) and when it was written; shown to its owner alone when they press its button, never posted.
 * - `research_requests`: the background research the thread's users asked for — who asked, the topic, the status
 *   (`running` / `done` / `failed` / `cancelled`), the chat message ID of its card, and when it was asked, last
 *   changed and ended (`finished_at`, NULL while `running`).
 * - `research_questions`: the questions a research request is split into, in order (`position`) — the question,
 *   its status (`pending` / `running` / `answered` / `failed`), the answer (only when `answered`), its sources (a
 *   JSON array of URLs), why it failed, and when it last changed.
 * - `meeting_proposals`: the meetings the thread was asked to find a time for — who asked, the title, the length in
 *   minutes, the attendees (a JSON array of `ChatUser`), the candidate slots (a JSON array of their start and end;
 *   once scheduled, the chosen slot alone),
 *   the chat message ID of its card, the status (`proposed` / `scheduled` / `cancelled`), whether the requester
 *   asked for a minutes document (`minutes_doc`, 0 or 1) and its link once created together with the start and end of the candidate it was written for
 *   (`minutes_start` / `minutes_end`), and, once scheduled, the
 *   calendar event's ID and link and its Google Meet link; and the requester's time zone when they asked (`time_zone`).
 * - `calendar_changes`: the changes to a Google Calendar event proposed on a card for its requester to confirm — who
 *   asked, the operation (`create` / `update` / `delete` / `respond`), the calendar and the event (NULL for `create`
 *   until it is created), what to change (`changes`, a JSON object that also keeps the event as it was read when
 *   proposed, and once decided the event's link or why it failed), the status (`pending` / `done` / `cancelled` /
 *   `failed`), the chat message ID of its card, and when it was proposed and decided (NULL while `pending`).
 *
 * Idempotent: versions already applied are skipped, so it is called on every start. The caller must run it
 * inside one transaction so that a failed version leaves nothing half-applied.
 *
 * @param run Executes one statement; see {@link SqlRun}.
 * @param target The version to stop at; defaults to {@link THREAD_SCHEMA_VERSION}. Tests pass an older one to
 *   build a database as an earlier release left it. A database already past it is left as it is.
 * @returns The version the database was at before the call.
 * @throws If the database is at a newer version than this code knows, which means a rollback of the Worker.
 */
export function migrateThreadSchema(
	run: SqlRun,
	target: number = MIGRATIONS.length,
): number {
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
	const version = Math.max(current, Math.min(target, MIGRATIONS.length));
	for (const statements of MIGRATIONS.slice(current, version)) {
		for (const statement of statements) {
			run(statement);
		}
	}
	if (row === undefined) {
		run("INSERT INTO thread_schema_version (version) VALUES (?)", version);
	} else if (current < version) {
		run("UPDATE thread_schema_version SET version = ?", version);
	}
	return current;
}
