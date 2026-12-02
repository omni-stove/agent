-- Times are Unix epoch milliseconds set by the Worker, so D1 and the Agents' SQLite share one representation.
-- Users are stored as (platform, user ID) pairs because Chat SDK user IDs are only unique within a platform.

CREATE TABLE threads (
	thread_id TEXT PRIMARY KEY NOT NULL CHECK (thread_id <> ''),
	repo TEXT NOT NULL CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	-- NULL until the parent issue has been created for the thread's request.
	issue_number INTEGER CHECK (issue_number > 0),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

-- The planner webhook only knows (repo, issue), and must lead back to exactly one thread.
CREATE UNIQUE INDEX threads_repo_issue ON threads (repo, issue_number) WHERE issue_number IS NOT NULL;

CREATE TABLE user_links (
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	github_login TEXT NOT NULL CHECK (github_login <> ''),
	-- NULL for the users seeded from the former INITIAL_USERS secret, who were registered by no one.
	registered_by_platform TEXT,
	registered_by_user_id TEXT,
	created_at INTEGER NOT NULL,
	PRIMARY KEY (platform, user_id),
	CHECK ((registered_by_platform IS NULL) = (registered_by_user_id IS NULL))
);

-- GitHub logins are case-insensitive, and one login may be linked from several platforms.
CREATE INDEX user_links_github_login ON user_links (github_login COLLATE NOCASE);

-- Named issue_references because REFERENCES is an SQL keyword.
CREATE TABLE issue_references (
	-- Must match planner-references.schema.json (^[A-Za-z0-9_-]+$); it is also the download path segment.
	id TEXT PRIMARY KEY NOT NULL CHECK (id <> '' AND id NOT GLOB '*[^A-Za-z0-9_-]*'),
	repo TEXT NOT NULL CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	issue_number INTEGER NOT NULL CHECK (issue_number > 0),
	-- The planner reads in this order and relies on it for prompt caching, so new material is appended.
	position INTEGER NOT NULL CHECK (position >= 0),
	title TEXT NOT NULL,
	url TEXT NOT NULL CHECK (url <> ''),
	content_type TEXT NOT NULL CHECK (content_type <> ''),
	snapshot_key TEXT NOT NULL CHECK (snapshot_key <> ''),
	created_at INTEGER NOT NULL,
	UNIQUE (repo, issue_number, position)
);
