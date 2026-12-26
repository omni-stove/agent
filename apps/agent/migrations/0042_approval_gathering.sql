-- Approvals whose materials are gathered after they are asked for (src/approvals/evidence.ts).
--
-- Gathering searches the shared folders and the past approvals and has a model read what it found, which takes longer
-- than a reply should, so an approval is now created at gathering, with no materials, and moves to pending once they
-- are gathered and the requester's confirmation card is posted. SQLite cannot change a CHECK in place, so the table is
-- built again.
--
-- revision counts the requester's changes before 送る: materials gathered for an older revision are not kept, so that a
-- gathering that was running when the request was changed does not post a card of what it was before.
--
-- gather_lease_until is when a process that took the gathering is taken as stopped; until then no other takes it.
-- gather_attempts counts how many times it was taken, so that one that keeps stopping ends with what could be gathered.
CREATE TABLE approvals_new (
	id INTEGER PRIMARY KEY,
	platform TEXT NOT NULL CHECK (platform = 'slack'),
	requester_id TEXT NOT NULL CHECK (requester_id <> ''),
	approver_id TEXT NOT NULL CHECK (approver_id <> ''),
	subject TEXT NOT NULL CHECK (subject <> ''),
	details TEXT NOT NULL CHECK (details <> ''),
	conditions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(conditions) AND json_type(conditions) = 'array'),
	deadline_at INTEGER,
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	confirmation_message_id TEXT CHECK (confirmation_message_id <> ''),
	request_message_id TEXT CHECK (request_message_id <> ''),
	-- NULL only while gathering, before the materials are gathered.
	materials TEXT CHECK (materials IS NULL OR (json_valid(materials) AND json_type(materials) = 'object')),
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	time_zone TEXT NOT NULL CHECK (time_zone <> ''),
	status TEXT NOT NULL DEFAULT 'pending' CHECK (
		status IN ('gathering', 'pending', 'requested', 'approved', 'rejected', 'withdrawn', 'failed')
	),
	reason TEXT CHECK (reason <> ''),
	decided_by TEXT CHECK (decided_by <> ''),
	decided_at INTEGER,
	requested_at INTEGER,
	reminders_sent INTEGER NOT NULL DEFAULT 0 CHECK (reminders_sent BETWEEN 0 AND 3),
	next_nudge_at INTEGER,
	escalated_at INTEGER,
	revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
	gather_attempts INTEGER NOT NULL DEFAULT 0 CHECK (gather_attempts >= 0),
	gather_lease_until INTEGER,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	CHECK (approver_id <> requester_id),
	CHECK ((decided_at IS NOT NULL) = (status IN ('approved', 'rejected'))),
	CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
	CHECK (decided_by IS NULL OR decided_by = approver_id),
	CHECK (status <> 'rejected' OR reason IS NOT NULL),
	CHECK (reason IS NULL OR status IN ('approved', 'rejected')),
	CHECK (status IN ('gathering', 'pending', 'withdrawn') OR requested_at IS NOT NULL),
	CHECK (status NOT IN ('gathering', 'pending') OR requested_at IS NULL),
	CHECK (next_nudge_at IS NULL OR status = 'requested'),
	CHECK (materials IS NOT NULL OR status IN ('gathering', 'withdrawn')),
	CHECK (gather_lease_until IS NULL OR status = 'gathering')
);

INSERT INTO approvals_new (id, platform, requester_id, approver_id, subject, details, conditions, deadline_at, thread_id,
	confirmation_message_id, request_message_id, materials, locale, time_zone, status, reason, decided_by, decided_at,
	requested_at, reminders_sent, next_nudge_at, escalated_at, created_at, updated_at)
SELECT id, platform, requester_id, approver_id, subject, details, conditions, deadline_at, thread_id,
	confirmation_message_id, request_message_id, materials, locale, time_zone, status, reason, decided_by, decided_at,
	requested_at, reminders_sent, next_nudge_at, escalated_at, created_at, updated_at
FROM approvals;

DROP TABLE approvals;

ALTER TABLE approvals_new RENAME TO approvals;

CREATE INDEX approvals_thread ON approvals (thread_id, id);

CREATE INDEX approvals_nudge ON approvals (next_nudge_at) WHERE status = 'requested';

CREATE INDEX approvals_unposted ON approvals (requested_at) WHERE status = 'requested' AND request_message_id IS NULL;

CREATE INDEX approvals_decided ON approvals (decided_at) WHERE status IN ('approved', 'rejected');

-- The sweep takes up the gatherings whose process stopped.
CREATE INDEX approvals_gathering ON approvals (gather_lease_until) WHERE status = 'gathering';
