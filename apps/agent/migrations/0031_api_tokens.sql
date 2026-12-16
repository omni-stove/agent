-- The tokens with which outside programs ask the agent for a turn in one channel (`POST /api/turns`). The token itself
-- is shown once to the admin who issued it and never stored: a leak of D1 must not let anyone call the API.
CREATE TABLE api_tokens (
	id INTEGER PRIMARY KEY,
	-- Unique among the platform's tokens still in use, regardless of ASCII case; a revoked token's name may be reused.
	name TEXT NOT NULL COLLATE NOCASE CHECK (name <> ''),
	-- The lowercase hex SHA-256 of the token.
	token_sha256 TEXT NOT NULL UNIQUE CHECK (length(token_sha256) = 64 AND token_sha256 NOT GLOB '*[^0-9a-f]*'),
	-- Who issued it, on the platform of its channel; the turns it asks for run as them.
	platform TEXT NOT NULL CHECK (platform <> ''),
	issued_by TEXT NOT NULL CHECK (issued_by <> ''),
	-- The only channel its turns are posted in.
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	-- The language of what is posted for its turns: the thread's it was issued in.
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	created_at INTEGER NOT NULL,
	last_used_at INTEGER,
	revoked_at INTEGER
);

CREATE UNIQUE INDEX api_tokens_active_name ON api_tokens (platform, name) WHERE revoked_at IS NULL;

-- The turns accepted through the API, one per token and Idempotency-Key, so that a retried request runs once. The
-- prompt is not kept: `body_sha256` is enough to tell a retry from another request under the same key.
CREATE TABLE api_turns (
	id INTEGER PRIMARY KEY,
	token_id INTEGER NOT NULL REFERENCES api_tokens (id) ON DELETE CASCADE,
	idempotency_key TEXT NOT NULL CHECK (idempotency_key <> '' AND length(idempotency_key) <= 255),
	body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64 AND body_sha256 NOT GLOB '*[^0-9a-f]*'),
	-- accepted: taken, not posted yet; running: posted and running in `thread_id`; answered / failed: it ended.
	status TEXT NOT NULL CHECK (status IN ('accepted', 'running', 'answered', 'failed')),
	thread_id TEXT CHECK (thread_id IS NULL OR thread_id <> ''),
	-- The link to the post the turn runs under, returned again to a retry; NULL when the platform gave none to make it from.
	post_url TEXT CHECK (post_url IS NULL OR (post_url <> '' AND thread_id IS NOT NULL)),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	UNIQUE (token_id, idempotency_key),
	CHECK ((status = 'accepted') = (thread_id IS NULL))
);

CREATE INDEX api_turns_recent ON api_turns (token_id, created_at);
