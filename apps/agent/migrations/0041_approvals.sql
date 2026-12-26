-- Approvals the agent asks one approver for on someone's behalf in Slack (src/approvals/).
--
-- Display names are not kept: they are read from Slack each time a card is drawn.

-- One approval asked of one approver.
--
-- status moves pending (the requester's confirmation card waits for 送る) → requested (the approver's card is posted)
-- → approved or rejected. pending may end at withdrawn (やめる); requested may end at withdrawn (取り下げ) or at failed
-- (the approver's card could not be posted).
--
-- The approver is not told of it while it is pending: requested_at is set by the one statement that moves it on, so
-- that two presses of 送る post one card. decided_* are set by the one statement that decides it, which checks the
-- status and the approver, so that two presses of 承認 or 差し戻し decide it once.
CREATE TABLE approvals (
	id INTEGER PRIMARY KEY,
	platform TEXT NOT NULL CHECK (platform = 'slack'),
	requester_id TEXT NOT NULL CHECK (requester_id <> ''),
	approver_id TEXT NOT NULL CHECK (approver_id <> ''),
	subject TEXT NOT NULL CHECK (subject <> ''),
	details TEXT NOT NULL CHECK (details <> ''),
	-- The terms it is asked on (an amount, a counterparty, …), as a JSON array of {"label", "value"}.
	conditions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(conditions) AND json_type(conditions) = 'array'),
	-- Unix epoch milliseconds, as are the other times; NULL when the requester gave none.
	deadline_at INTEGER,
	-- The Chat SDK thread it was asked in, where every card and post goes.
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	confirmation_message_id TEXT CHECK (confirmation_message_id <> ''),
	-- The approver's card (承認 / 差し戻し); NULL until it is posted.
	request_message_id TEXT CHECK (request_message_id <> ''),
	-- What the approver decides on: similar past cases, the rules that apply and how this one differs, each with the
	-- links and quotes of their sources, or why none was found or could be looked for (ApprovalMaterials).
	materials TEXT NOT NULL CHECK (json_valid(materials) AND json_type(materials) = 'object'),
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	time_zone TEXT NOT NULL CHECK (time_zone <> ''),
	status TEXT NOT NULL DEFAULT 'pending' CHECK (
		status IN ('pending', 'requested', 'approved', 'rejected', 'withdrawn', 'failed')
	),
	-- Why the approver decided as they did: required to reject, optional to approve.
	reason TEXT CHECK (reason <> ''),
	decided_by TEXT CHECK (decided_by <> ''),
	decided_at INTEGER,
	requested_at INTEGER,
	-- How many times the approver was reminded, the next reminder (or, after the last, when the requester is told it
	-- is still undecided), and when the requester was told.
	reminders_sent INTEGER NOT NULL DEFAULT 0 CHECK (reminders_sent BETWEEN 0 AND 3),
	next_nudge_at INTEGER,
	escalated_at INTEGER,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	CHECK (approver_id <> requester_id),
	CHECK ((decided_at IS NOT NULL) = (status IN ('approved', 'rejected'))),
	CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
	CHECK (decided_by IS NULL OR decided_by = approver_id),
	CHECK (status <> 'rejected' OR reason IS NOT NULL),
	CHECK (reason IS NULL OR status IN ('approved', 'rejected')),
	CHECK (status IN ('pending', 'withdrawn') OR requested_at IS NOT NULL),
	CHECK (status <> 'pending' OR requested_at IS NULL),
	CHECK (next_nudge_at IS NULL OR status = 'requested')
);

-- The conversation reads the approvals asked in its thread.
CREATE INDEX approvals_thread ON approvals (thread_id, id);

-- The sweep reads the reminders that are due, and the approvals whose card was being posted by a process that stopped.
CREATE INDEX approvals_nudge ON approvals (next_nudge_at) WHERE status = 'requested';

CREATE INDEX approvals_unposted ON approvals (requested_at) WHERE status = 'requested' AND request_message_id IS NULL;

-- Decided approvals are searched as past cases, the newest first.
CREATE INDEX approvals_decided ON approvals (decided_at) WHERE status IN ('approved', 'rejected');
