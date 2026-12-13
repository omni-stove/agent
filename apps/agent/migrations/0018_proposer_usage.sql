-- The proposer's usage is recorded as `proposer`. One proposer run reads a whole repo and files any number of
-- proposals (none when it fails), so its row has no issue, unlike a planner or issue-worker run.
--
-- SQLite cannot change a CHECK constraint, so llm_usage is rebuilt: a new table is created, the rows are copied with
-- their IDs, the old table is dropped and the new one takes its name. No other table references llm_usage.

CREATE TABLE llm_usage_new (
	id INTEGER PRIMARY KEY,
	source TEXT NOT NULL CHECK (source IN ('conversation', 'planner', 'issue-worker', 'proposer')),
	-- The Chat SDK thread ID. NULL for a workflow run whose thread is not known, and for a proposer run.
	thread_id TEXT CHECK (thread_id <> ''),
	-- NULL for a conversation turn outside a channel bound to a repo.
	repo TEXT COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	-- The issue the call worked on: the run's issue for a workflow, the request's parent issue for a conversation.
	issue_number INTEGER CHECK (issue_number > 0),
	model TEXT NOT NULL CHECK (model <> ''),
	input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
	output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
	cache_read_tokens INTEGER NOT NULL CHECK (cache_read_tokens >= 0),
	cache_write_tokens INTEGER NOT NULL CHECK (cache_write_tokens >= 0),
	-- NULL when the price of the model is not known; the tokens are kept so that it can be computed later.
	cost_usd REAL CHECK (cost_usd >= 0),
	-- GitHub Actions' run ID for a workflow; NULL for a conversation.
	run_id TEXT CHECK (run_id <> '' AND run_id NOT GLOB '*[^0-9]*'),
	recorded_at INTEGER NOT NULL,
	run_attempt INTEGER CHECK (run_attempt IS NULL OR (run_attempt > 0 AND run_id IS NOT NULL)),
	CHECK (issue_number IS NULL OR repo IS NOT NULL),
	CHECK (source <> 'conversation' OR (thread_id IS NOT NULL AND run_id IS NULL)),
	CHECK (source = 'conversation' OR repo IS NOT NULL),
	CHECK (source IN ('conversation', 'proposer') OR issue_number IS NOT NULL),
	CHECK (source <> 'proposer' OR (thread_id IS NULL AND issue_number IS NULL))
);

INSERT INTO llm_usage_new (id, source, thread_id, repo, issue_number, model, input_tokens, output_tokens,
	cache_read_tokens, cache_write_tokens, cost_usd, run_id, recorded_at, run_attempt)
	SELECT id, source, thread_id, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens,
		cache_write_tokens, cost_usd, run_id, recorded_at, run_attempt FROM llm_usage;

DROP TABLE llm_usage;

ALTER TABLE llm_usage_new RENAME TO llm_usage;

CREATE INDEX llm_usage_recorded_at ON llm_usage (recorded_at);

CREATE INDEX llm_usage_issue ON llm_usage (repo, issue_number) WHERE issue_number IS NOT NULL;

CREATE INDEX llm_usage_thread ON llm_usage (thread_id) WHERE thread_id IS NOT NULL;

CREATE UNIQUE INDEX llm_usage_run_attempt ON llm_usage (source, run_id, run_attempt) WHERE run_attempt IS NOT NULL;
