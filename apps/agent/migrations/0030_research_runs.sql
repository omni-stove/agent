-- One row per background research `web_search` took (src/research/runs.ts). In D1 rather than the thread Agent's
-- SQLite, as how many a person asked for is counted across every thread they asked in.
CREATE TABLE research_runs (
	id INTEGER PRIMARY KEY,
	-- Who asked.
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	-- The Chat SDK thread ID, and the ID of the request in that thread's `research_requests`.
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	request_id INTEGER NOT NULL CHECK (request_id > 0),
	-- Unix epoch milliseconds.
	created_at INTEGER NOT NULL,
	UNIQUE (thread_id, request_id)
);

CREATE INDEX research_runs_requester ON research_runs (platform, user_id, created_at);
