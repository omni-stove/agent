-- Gmail mail that asks about a product, answered by investigating the product's repo and saving a reply as a Gmail
-- draft (src/mail-replies/). Nothing is sent from here: the reply waits in the person's drafts.
--
-- No table keeps a message's subject, sender or body. They are read from Gmail each time they are needed, so that a
-- leak of D1 does not leak anyone's mail, and a message deleted or moved in Gmail stops being read.

-- What one person asked to be watched: the new mail matching `query` in the mailbox of the Google account they linked
-- is triaged and posted in `channel_id`. Unregistering the person drops their watches, as it drops their Google link.
CREATE TABLE mail_watches (
	id INTEGER PRIMARY KEY,
	-- Who registered it, on the platform of the channel; the mailbox read is their Google link's.
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	github_login TEXT NOT NULL CHECK (github_login <> ''),
	-- A Gmail search, as typed in Gmail's search box.
	query TEXT NOT NULL CHECK (query <> ''),
	-- The channel the mail is posted in, on `platform`.
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	-- The repo whose code the questions are asked of.
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	-- The language of what is posted for it.
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	-- Unix epoch milliseconds.
	created_at INTEGER NOT NULL,
	-- When the mailbox was last searched for it; NULL until the first time.
	checked_at INTEGER,
	-- When it was stopped; NULL while it is watched.
	stopped_at INTEGER,
	FOREIGN KEY (platform, user_id) REFERENCES user_links (platform, user_id) ON DELETE CASCADE
);

-- The sweep reads the watches in use, the least recently checked first.
CREATE INDEX mail_watches_active ON mail_watches (checked_at) WHERE stopped_at IS NULL;

CREATE INDEX mail_watches_owner ON mail_watches (platform, user_id) WHERE stopped_at IS NULL;

-- One row per message to be answered, from a watch or asked for by hand.
--
-- status moves received → investigating (a question was asked of the repo) → writing → drafting → drafted, or
-- received → writing when nothing needs investigating. received may end at not_needed (no reply is needed) or
-- confidential (the mail is posted only in the private channel of mail_confidential_channels). A message whose Gmail
-- thread got a newer one to answer ends at superseded; one that could not go on ends at failed.
--
-- lease_token and lease_until mark the process working on the message, so that another one leaves it alone until it is
-- released or `lease_until` passes.
CREATE TABLE mail_jobs (
	id INTEGER PRIMARY KEY,
	-- The watch that found it; NULL for one asked for by hand.
	watch_id INTEGER REFERENCES mail_watches (id) ON DELETE CASCADE,
	-- Who it is done for: the watch's owner, or who asked for it. The mailbox is their Google link's.
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	github_login TEXT NOT NULL CHECK (github_login <> ''),
	-- Gmail's ids in that mailbox.
	gmail_message_id TEXT NOT NULL CHECK (gmail_message_id <> ''),
	gmail_thread_id TEXT NOT NULL CHECK (gmail_thread_id <> ''),
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	-- The channel it is posted in, on `platform`, and the Chat SDK thread of that post; NULL until it is posted.
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	thread_id TEXT CHECK (thread_id <> ''),
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	-- The question asked of the repo (investigations.id), and its answer once it came.
	investigation_id TEXT CHECK (length(investigation_id) = 32 AND investigation_id NOT GLOB '*[^0-9a-f]*'),
	investigation_answer TEXT CHECK (investigation_answer <> ''),
	status TEXT NOT NULL DEFAULT 'received' CHECK (
		status IN (
			'received', 'investigating', 'writing', 'drafting', 'drafted', 'not_needed', 'confidential', 'superseded',
			'failed'
		)
	),
	-- Gmail's draft id and the URL that opens it.
	draft_id TEXT CHECK (draft_id <> ''),
	draft_url TEXT CHECK (draft_url <> ''),
	-- When it was told to its person in a digest; NULL until then.
	digested_at INTEGER,
	lease_token TEXT CHECK (lease_token <> ''),
	lease_until INTEGER,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	FOREIGN KEY (platform, user_id) REFERENCES user_links (platform, user_id) ON DELETE CASCADE,
	CHECK ((draft_id IS NULL) = (draft_url IS NULL)),
	CHECK (status <> 'drafted' OR draft_id IS NOT NULL),
	CHECK (investigation_answer IS NULL OR investigation_id IS NOT NULL),
	CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
	CHECK (lease_token IS NULL OR status IN ('received', 'investigating', 'writing', 'drafting'))
);

-- A watch finds a message once, however often its mailbox is searched. Those asked for by hand are not limited.
CREATE UNIQUE INDEX mail_jobs_watch_message ON mail_jobs (watch_id, gmail_message_id) WHERE watch_id IS NOT NULL;

-- The answer of an investigation finds the one message that asked it.
CREATE UNIQUE INDEX mail_jobs_investigation ON mail_jobs (investigation_id) WHERE investigation_id IS NOT NULL;

-- The sweep reads the messages still going, the least recently moved first.
CREATE INDEX mail_jobs_open ON mail_jobs (updated_at)
	WHERE status IN ('received', 'investigating', 'writing', 'drafting');

-- A newer message of the same Gmail thread finds the older ones it replaces.
CREATE INDEX mail_jobs_gmail_thread ON mail_jobs (platform, user_id, gmail_thread_id);

CREATE INDEX mail_jobs_undigested ON mail_jobs (platform, user_id, created_at) WHERE digested_at IS NULL;

-- The private channel the confidential mail is posted in instead of the watch's channel. A deployment serves one
-- workspace per platform, so the platform alone tells the workspace.
CREATE TABLE mail_confidential_channels (
	platform TEXT PRIMARY KEY CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	-- The GitHub login of who set it last.
	updated_by TEXT NOT NULL CHECK (updated_by <> ''),
	updated_at INTEGER NOT NULL
);

-- The model calls that triage mail and write its replies are recorded as `mail`. They run in the Worker, not in a
-- workflow, so they have no run; a message is triaged before it is posted anywhere, so the thread may be unknown.
--
-- SQLite cannot change a CHECK constraint, so llm_usage is rebuilt as in 0026_investigations.sql.
CREATE TABLE llm_usage_new (
	id INTEGER PRIMARY KEY,
	source TEXT NOT NULL CHECK (
		source IN ('conversation', 'planner', 'issue-worker', 'proposer', 'release-demo', 'investigator', 'mail')
	),
	-- The Chat SDK thread ID. NULL for a workflow run whose thread is not known, for a proposer or release-demo run,
	-- and for mail not posted yet.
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
	-- GitHub Actions' run ID for a workflow; NULL for a conversation and for mail.
	run_id TEXT CHECK (run_id <> '' AND run_id NOT GLOB '*[^0-9]*'),
	recorded_at INTEGER NOT NULL,
	run_attempt INTEGER CHECK (run_attempt IS NULL OR (run_attempt > 0 AND run_id IS NOT NULL)),
	CHECK (issue_number IS NULL OR repo IS NOT NULL),
	CHECK (source <> 'conversation' OR (thread_id IS NOT NULL AND run_id IS NULL)),
	CHECK (source = 'conversation' OR repo IS NOT NULL),
	CHECK (source IN ('conversation', 'proposer', 'release-demo', 'investigator', 'mail') OR issue_number IS NOT NULL),
	CHECK (source NOT IN ('proposer', 'release-demo') OR (thread_id IS NULL AND issue_number IS NULL)),
	CHECK (source <> 'investigator' OR issue_number IS NULL),
	CHECK (source <> 'mail' OR (issue_number IS NULL AND run_id IS NULL))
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
