-- The questions about a repo's code that the conversation's ask_repo dispatched to the repo's investigator.yml, whose
-- answer comes back to POST /webhooks/investigations and is posted in the thread the question was asked in.
--
-- status moves dispatched → answered (the answer was posted) or failed (the run reported it could not answer), or
-- dispatched → timed_out when no result came within 15 minutes of dispatched_at; a result that comes after that
-- still moves it to answered or failed. settled_at is when it left dispatched. requested_by is the GitHub login of
-- who asked; locale is the thread's language, which the answer is written in.
CREATE TABLE investigations (
	id TEXT PRIMARY KEY CHECK (length(id) = 32 AND id NOT GLOB '*[^0-9a-f]*'),
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	requested_by TEXT NOT NULL CHECK (requested_by <> ''),
	question TEXT NOT NULL CHECK (question <> ''),
	status TEXT NOT NULL DEFAULT 'dispatched' CHECK (status IN ('dispatched', 'answered', 'failed', 'timed_out')),
	-- The investigator.yml run that answered; NULL until a result comes.
	run_url TEXT CHECK (run_url <> ''),
	dispatched_at INTEGER NOT NULL,
	settled_at INTEGER,
	CHECK ((status = 'dispatched') = (settled_at IS NULL)),
	CHECK (status IN ('answered', 'failed') OR run_url IS NULL)
);

-- The sweep for questions left without a result reads only those still dispatched, oldest first.
CREATE INDEX investigations_dispatched ON investigations (dispatched_at) WHERE status = 'dispatched';

-- The usage of investigator.yml's agent is recorded as `investigator`. Like a proposer run it works on no issue, but
-- it answers one thread's question, so the thread is kept when the investigation is known.
--
-- SQLite cannot change a CHECK constraint, so llm_usage is rebuilt as in 0023_release_demo_usage.sql.
CREATE TABLE llm_usage_new (
	id INTEGER PRIMARY KEY,
	source TEXT NOT NULL CHECK (source IN ('conversation', 'planner', 'issue-worker', 'proposer', 'release-demo', 'investigator')),
	-- The Chat SDK thread ID. NULL for a workflow run whose thread is not known, and for a proposer or release-demo run.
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
	CHECK (source IN ('conversation', 'proposer', 'release-demo', 'investigator') OR issue_number IS NOT NULL),
	CHECK (source NOT IN ('proposer', 'release-demo') OR (thread_id IS NULL AND issue_number IS NULL)),
	CHECK (source <> 'investigator' OR issue_number IS NULL)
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
