-- The improvement proposals posted to a repo's bound channel, each with its parent issue (labelled `proposal`)
-- and the card a person adopts or rejects it with. The buttons only write here, without the model.
--
-- status moves proposed → adopted, proposed → rejecting (rejected, waiting for the reason in the thread) →
-- rejected, or proposed → expired (no answer for 7 days, closed as undecided without a non-goal). decided_by is
-- the GitHub login of who pressed adopt or reject; an expired proposal was decided by no one.
CREATE TABLE proposals (
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	issue_number INTEGER NOT NULL CHECK (issue_number > 0),
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	status TEXT NOT NULL DEFAULT 'proposed'
		CHECK (status IN ('proposed', 'adopted', 'rejecting', 'rejected', 'expired')),
	created_at INTEGER NOT NULL,
	decided_at INTEGER,
	decided_by TEXT CHECK (decided_by <> ''),
	PRIMARY KEY (repo, issue_number),
	CHECK ((status = 'proposed') = (decided_at IS NULL)),
	CHECK ((status IN ('adopted', 'rejecting', 'rejected')) = (decided_by IS NOT NULL))
);

-- A repo with 3 proposals still unanswered gets no new one, and those unanswered for 7 days expire.
CREATE INDEX proposals_unanswered ON proposals (repo, created_at) WHERE status = 'proposed';
