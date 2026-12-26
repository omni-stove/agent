-- Checklists of steps the agent walks people through when something happens, such as someone joining the workspace
-- (src/checklists/). Times are Unix epoch milliseconds; days are YYYY-MM-DD in the run's time zone.

-- What an admin registered: what starts a checklist, where it is announced and its steps.
--
-- trigger_kind and trigger_config are not limited by a CHECK to the kinds known today, so that a kind can be added in
-- src/checklists/triggers.ts without rebuilding the table; the code refuses a template whose trigger it cannot read.
CREATE TABLE checklist_templates (
	id INTEGER PRIMARY KEY,
	platform TEXT NOT NULL CHECK (platform = 'slack'),
	name TEXT NOT NULL CHECK (name <> ''),
	trigger_kind TEXT NOT NULL CHECK (trigger_kind <> ''),
	-- The trigger as a JSON object with its kind and its settings (the channel joined, the cron rule).
	trigger_config TEXT NOT NULL CHECK (json_valid(trigger_config) AND json_type(trigger_config) = 'object'),
	-- The public channel the checklist is announced in.
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	-- The steps as a JSON array of {"text", "assignee", "dueBusinessDays", "condition"}, in the order shown.
	items TEXT NOT NULL CHECK (json_valid(items) AND json_type(items) = 'array' AND json_array_length(items) >= 1),
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	-- The zone its days, business days and schedule are read in.
	time_zone TEXT NOT NULL CHECK (time_zone <> ''),
	-- The admin who registered it.
	created_by TEXT NOT NULL CHECK (created_by <> ''),
	-- When the trigger was last set: a schedule starts only at times after it, so that setting one does not start the
	-- checklist for a time already past.
	trigger_since INTEGER NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX checklist_templates_name ON checklist_templates (platform, name COLLATE NOCASE);

CREATE INDEX checklist_templates_trigger ON checklist_templates (platform, trigger_kind);

-- One checklist started from a template. Its name, channel, language, zone and steps are copied when it starts, so that
-- changing the template later leaves the checklists already running as they were.
--
-- status moves active → completed (every step done) or active → cancelled.
CREATE TABLE checklist_runs (
	id INTEGER PRIMARY KEY,
	template_id INTEGER NOT NULL REFERENCES checklist_templates (id),
	-- What started it, e.g. the person who joined or the scheduled time; the unique index below keeps the same
	-- occurrence, delivered twice, from starting it twice.
	occurrence TEXT NOT NULL CHECK (occurrence <> ''),
	platform TEXT NOT NULL CHECK (platform = 'slack'),
	name TEXT NOT NULL CHECK (name <> ''),
	trigger_kind TEXT NOT NULL CHECK (trigger_kind <> ''),
	-- The person it is about (who joined); NULL for a scheduled one.
	subject_id TEXT CHECK (subject_id <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	time_zone TEXT NOT NULL CHECK (time_zone <> ''),
	status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
	started_at INTEGER NOT NULL,
	-- When it was completed or cancelled, and who cancelled it.
	ended_at INTEGER,
	cancelled_by TEXT CHECK (cancelled_by <> ''),
	-- When posting the announcement began; it is set before posting, so that two processes never both post it.
	start_notice_at INTEGER,
	-- The announcement's post and the Chat SDK thread under it; NULL until it is posted.
	start_message_id TEXT CHECK (start_message_id <> ''),
	start_thread_id TEXT CHECK (start_thread_id <> ''),
	-- When posting that every step is done began; set before posting, as start_notice_at.
	done_notice_at INTEGER,
	updated_at INTEGER NOT NULL,
	CHECK ((ended_at IS NULL) = (status = 'active')),
	CHECK (cancelled_by IS NULL OR status = 'cancelled'),
	CHECK (done_notice_at IS NULL OR status = 'completed'),
	CHECK ((start_message_id IS NULL) = (start_thread_id IS NULL)),
	CHECK (start_message_id IS NULL OR start_notice_at IS NOT NULL)
);

CREATE UNIQUE INDEX checklist_runs_occurrence ON checklist_runs (template_id, occurrence);

-- The sweep reads the running checklists, those whose announcement is not posted, and those completed and not told.
CREATE INDEX checklist_runs_active ON checklist_runs (time_zone, id) WHERE status = 'active';

CREATE INDEX checklist_runs_unannounced ON checklist_runs (id) WHERE start_notice_at IS NULL AND status <> 'cancelled';

CREATE INDEX checklist_runs_untold ON checklist_runs (id) WHERE status = 'completed' AND done_notice_at IS NULL;

-- The steps of one checklist, copied from its template when it started.
CREATE TABLE checklist_run_items (
	run_id INTEGER NOT NULL REFERENCES checklist_runs (id) ON DELETE CASCADE,
	-- The step's place in the template, from 0.
	position INTEGER NOT NULL CHECK (position >= 0),
	text TEXT NOT NULL CHECK (text <> ''),
	-- subject: the person the checklist is about; user: a person the template named.
	assignee_kind TEXT NOT NULL CHECK (assignee_kind IN ('subject', 'user')),
	assignee_id TEXT NOT NULL CHECK (assignee_id <> ''),
	-- The last day to do it.
	due_on TEXT NOT NULL CHECK (due_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	-- What completes it without anyone pressing a button, as a JSON object; NULL for a step its assignee completes.
	condition TEXT CHECK (condition IS NULL OR (json_valid(condition) AND json_type(condition) = 'object')),
	completed_at INTEGER,
	-- Who pressed its button; NULL while it is not done and when its condition completed it.
	completed_by TEXT CHECK (completed_by <> ''),
	-- The last day its assignee was reminded of it; set before the reminder is sent, so that it is sent once a day.
	reminded_on TEXT CHECK (reminded_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	PRIMARY KEY (run_id, position),
	CHECK (completed_by IS NULL OR completed_at IS NOT NULL)
);

CREATE INDEX checklist_run_items_open ON checklist_run_items (run_id, assignee_id) WHERE completed_at IS NULL;
