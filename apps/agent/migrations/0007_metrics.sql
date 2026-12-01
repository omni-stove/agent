-- Operating metrics: what the LLM calls cost and what happened to each request. They are only ever appended, and
-- neither table references `threads`, so that a record outlives the thread it came from and a thread missing from
-- `threads` (a conversation before any request) does not make its record fail.

-- One LLM call, or one workflow run's total, by where it was spent.
CREATE TABLE llm_usage (
	id INTEGER PRIMARY KEY,
	source TEXT NOT NULL CHECK (source IN ('conversation', 'planner', 'issue-worker')),
	-- The Chat SDK thread ID. NULL for a workflow run whose thread is not known.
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
	CHECK (issue_number IS NULL OR repo IS NOT NULL),
	CHECK (source <> 'conversation' OR (thread_id IS NOT NULL AND run_id IS NULL)),
	CHECK (source = 'conversation' OR (repo IS NOT NULL AND issue_number IS NOT NULL))
);

CREATE INDEX llm_usage_recorded_at ON llm_usage (recorded_at);

CREATE INDEX llm_usage_issue ON llm_usage (repo, issue_number) WHERE issue_number IS NOT NULL;

CREATE INDEX llm_usage_thread ON llm_usage (thread_id) WHERE thread_id IS NOT NULL;

-- What happened to a request, one row per occurrence, for counting how often requests needed the user again.
CREATE TABLE request_events (
	id INTEGER PRIMARY KEY,
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	-- The request's parent issue; NULL for an event before it was created (e.g. a request cancelled at once).
	issue_number INTEGER CHECK (issue_number > 0),
	kind TEXT NOT NULL CHECK (
		kind IN (
			'question_asked', 'reminder_sent', 'decision_asked', 'replanned', 'retried', 'implemented', 'completed',
			'cancelled'
		)
	),
	-- A JSON object with what the kind needs, such as how many questions were asked or which child issue it was.
	detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail) AND json_type(detail) = 'object'),
	recorded_at INTEGER NOT NULL
);

CREATE INDEX request_events_thread ON request_events (thread_id, recorded_at);

CREATE INDEX request_events_issue ON request_events (repo, issue_number) WHERE issue_number IS NOT NULL;

CREATE INDEX request_events_kind ON request_events (kind, recorded_at);
