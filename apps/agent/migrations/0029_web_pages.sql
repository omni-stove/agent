-- The in-house pages `web_page` publishes. The HTML is in the SNAPSHOTS bucket at pages/<id>.html, which the pages
-- Worker serves at <origin>/<id> to anyone in the company; this table is who may change it and which thread it came
-- from.
CREATE TABLE web_pages (
	-- Random, of 128 bits or more, as the URL is all that keeps a page from being found.
	id TEXT PRIMARY KEY CHECK (length(id) >= 22),
	title TEXT NOT NULL CHECK (title <> ''),
	created_by_platform TEXT NOT NULL CHECK (created_by_platform <> ''),
	created_by_user_id TEXT NOT NULL CHECK (created_by_user_id <> ''),
	-- The Chat SDK thread ID of the thread it was made in.
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	-- Unix epoch milliseconds.
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	-- NULL while it is up; its HTML is deleted from the bucket when it is withdrawn.
	withdrawn_at INTEGER
);

CREATE INDEX web_pages_thread ON web_pages (thread_id, created_at);
