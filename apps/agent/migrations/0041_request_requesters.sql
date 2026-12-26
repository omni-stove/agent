-- Who made each request filed from a thread. The requester is otherwise kept only in the thread Agent's SQLite,
-- which cannot be searched across threads, and the pull requests of a request are authored by the App, so without
-- this a user's own requests (e.g. for their weekly report) could not be told from anyone else's.
--
-- Keyed by the parent issue rather than the thread, as `threads` keeps only a thread's latest request. Requests
-- filed before this table existed have no row. Not tied to `threads` by a foreign key, so that a request is still
-- known to be the user's after its thread has moved on to a later one.
CREATE TABLE request_requesters (
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	issue_number INTEGER NOT NULL CHECK (issue_number > 0),
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	created_at INTEGER NOT NULL,
	PRIMARY KEY (repo, issue_number)
);

-- A user's requests are read newest first over a period.
CREATE INDEX request_requesters_user ON request_requesters (platform, user_id, created_at);
