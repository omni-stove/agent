-- repo is COLLATE NOCASE in these tables because they are looked up by the repo name in a notification, which is
-- GitHub's canonical spelling, and GitHub treats names case-insensitively.

-- Which thread a filed child issue belongs to, written from the planner webhook's `filed`. A notification names
-- the issue it is about; a parent issue (labelled itself when the plan has no children) is found in `threads`.
CREATE TABLE issue_links (
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	issue_number INTEGER NOT NULL CHECK (issue_number > 0),
	thread_id TEXT NOT NULL REFERENCES threads (thread_id) ON DELETE CASCADE,
	parent_issue_number INTEGER NOT NULL CHECK (parent_issue_number > 0),
	kind TEXT NOT NULL CHECK (kind IN ('child', 'manual')),
	created_at INTEGER NOT NULL,
	PRIMARY KEY (repo, issue_number),
	CHECK (issue_number <> parent_issue_number)
);

-- Completion is decided over all children of a parent.
CREATE INDEX issue_links_parent ON issue_links (repo, parent_issue_number);

-- The planner and issue-worker runs the agent waits for. Only these two send run_started, so only they can be
-- tracked from start to finish; the other workflows' notifications need no ledger.
CREATE TABLE runs (
	id INTEGER PRIMARY KEY,
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	issue_number INTEGER NOT NULL CHECK (issue_number > 0),
	workflow TEXT NOT NULL CHECK (workflow IN ('planner', 'issue-worker')),
	-- NULL while expected: GitHub assigns the ID only when the run starts.
	run_id TEXT CHECK (run_id <> ''),
	status TEXT NOT NULL CHECK (status IN ('expected', 'running', 'finished')),
	-- NULL for a run the agent did not label for (e.g. a label added by hand), known only from its notification.
	labeled_at INTEGER,
	-- NULL for a finished run whose run_started was lost.
	started_at INTEGER,
	finished_at INTEGER,
	CHECK (
		(status = 'expected' AND run_id IS NULL AND labeled_at IS NOT NULL AND started_at IS NULL AND finished_at IS NULL)
		OR (status = 'running' AND run_id IS NOT NULL AND started_at IS NOT NULL AND finished_at IS NULL)
		OR (status = 'finished' AND run_id IS NOT NULL AND finished_at IS NOT NULL)
	)
);

-- A workflow may deliver the same notification twice (a retried step), which must not make a second row.
CREATE UNIQUE INDEX runs_run_id ON runs (run_id) WHERE run_id IS NOT NULL;

-- Re-labelling an issue whose run has not started yet waits for the same run, not for a second one.
CREATE UNIQUE INDEX runs_expected ON runs (repo, issue_number, workflow) WHERE status = 'expected';

-- The reconciliation runs only while this set is non-empty, and lists it every five minutes.
CREATE INDEX runs_active ON runs (status) WHERE status <> 'finished';

CREATE INDEX runs_issue ON runs (repo, issue_number);
