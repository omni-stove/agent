-- The replies (src/mail-replies/) read and write a mailbox of one of several providers: Gmail, Outlook (Microsoft
-- Graph) or a mailbox reached over IMAP. Each watch and each message names its provider, and a watch says what it
-- watches as criteria every provider can search (senders, recipients, a subject, a folder) rather than as a Gmail
-- search.
--
-- A Gmail search cannot be turned into criteria faithfully, so the watches registered before stop here; their owners
-- register them again with criteria.
--
-- SQLite cannot change a CHECK constraint or rename a column under one, so mail_watches and mail_jobs are rebuilt as
-- llm_usage was in 0032_mail_replies.sql. mail_jobs references mail_watches: the new mail_jobs references the new
-- mail_watches by its temporary name, which the rename of mail_watches_new rewrites, so that dropping the old
-- mail_watches deletes no row of the new mail_jobs through ON DELETE CASCADE.

CREATE TABLE mail_watches_new (
	id INTEGER PRIMARY KEY,
	-- Who registered it, on the platform of the channel; the mailbox read is theirs, of `provider`.
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	github_login TEXT NOT NULL CHECK (github_login <> ''),
	provider TEXT NOT NULL CHECK (provider IN ('gmail', 'outlook', 'imap')),
	-- What is watched, as a JSON object (MailCriteria in src/mail-replies/types.ts): `from` and `to`, arrays of addresses
	-- or domains, `subject` and `folder`. `{}` only for the watches stopped by this migration.
	criteria TEXT NOT NULL CHECK (json_valid(criteria) AND json_type(criteria) = 'object'),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	created_at INTEGER NOT NULL,
	checked_at INTEGER,
	stopped_at INTEGER,
	unavailable_at INTEGER,
	FOREIGN KEY (platform, user_id) REFERENCES user_links (platform, user_id) ON DELETE CASCADE
);

INSERT INTO mail_watches_new (id, platform, user_id, github_login, provider, criteria, channel_id, repo, locale,
	created_at, checked_at, stopped_at, unavailable_at)
	SELECT id, platform, user_id, github_login, 'gmail', '{}', channel_id, repo, locale, created_at, checked_at,
		coalesce(stopped_at, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)), unavailable_at
	FROM mail_watches;

CREATE TABLE mail_jobs_new (
	id INTEGER PRIMARY KEY,
	watch_id INTEGER REFERENCES mail_watches_new (id) ON DELETE CASCADE,
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	github_login TEXT NOT NULL CHECK (github_login <> ''),
	-- The mailbox it is in, and the provider's ids of the message and its thread (conversation) there. `thread_id` below
	-- is the chat thread it is posted in.
	provider TEXT NOT NULL CHECK (provider IN ('gmail', 'outlook', 'imap')),
	message_id TEXT NOT NULL CHECK (message_id <> ''),
	mail_thread_id TEXT NOT NULL CHECK (mail_thread_id <> ''),
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	thread_id TEXT CHECK (thread_id <> ''),
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	investigation_id TEXT CHECK (length(investigation_id) = 32 AND investigation_id NOT GLOB '*[^0-9a-f]*'),
	investigation_answer TEXT CHECK (investigation_answer <> ''),
	status TEXT NOT NULL DEFAULT 'received' CHECK (
		status IN (
			'received', 'investigating', 'writing', 'drafting', 'drafted', 'not_needed', 'confidential', 'superseded',
			'failed'
		)
	),
	-- The provider's draft id and the URL that opens it.
	draft_id TEXT CHECK (draft_id <> ''),
	draft_url TEXT CHECK (draft_url <> ''),
	digested_at INTEGER,
	lease_token TEXT CHECK (lease_token <> ''),
	lease_until INTEGER,
	attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
	posts TEXT NOT NULL DEFAULT '' CHECK (posts NOT GLOB '*  *' AND posts = trim(posts)),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	FOREIGN KEY (platform, user_id) REFERENCES user_links (platform, user_id) ON DELETE CASCADE,
	CHECK ((draft_id IS NULL) = (draft_url IS NULL)),
	CHECK (status <> 'drafted' OR draft_id IS NOT NULL),
	CHECK (investigation_answer IS NULL OR investigation_id IS NOT NULL),
	CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
	CHECK (lease_token IS NULL OR status IN ('received', 'investigating', 'writing', 'drafting'))
);

INSERT INTO mail_jobs_new (id, watch_id, platform, user_id, github_login, provider, message_id, mail_thread_id, repo,
	channel_id, thread_id, locale, investigation_id, investigation_answer, status, draft_id, draft_url, digested_at,
	lease_token, lease_until, attempts, posts, created_at, updated_at)
	SELECT id, watch_id, platform, user_id, github_login, 'gmail', gmail_message_id, gmail_thread_id, repo, channel_id,
		thread_id, locale, investigation_id, investigation_answer, status, draft_id, draft_url, digested_at, lease_token,
		lease_until, attempts, posts, created_at, updated_at
	FROM mail_jobs;

DROP TABLE mail_jobs;

DROP TABLE mail_watches;

ALTER TABLE mail_watches_new RENAME TO mail_watches;

ALTER TABLE mail_jobs_new RENAME TO mail_jobs;

CREATE INDEX mail_watches_active ON mail_watches (checked_at) WHERE stopped_at IS NULL;

CREATE INDEX mail_watches_owner ON mail_watches (platform, user_id) WHERE stopped_at IS NULL;

-- A watch reads one mailbox, so its id and the message's id tell the message.
CREATE UNIQUE INDEX mail_jobs_watch_message ON mail_jobs (watch_id, message_id) WHERE watch_id IS NOT NULL;

CREATE UNIQUE INDEX mail_jobs_investigation ON mail_jobs (investigation_id) WHERE investigation_id IS NOT NULL;

CREATE INDEX mail_jobs_open ON mail_jobs (updated_at)
	WHERE status IN ('received', 'investigating', 'writing', 'drafting');

-- A newer message of the same thread of the same mailbox finds the older ones it replaces.
CREATE INDEX mail_jobs_mail_thread ON mail_jobs (platform, user_id, provider, mail_thread_id);

CREATE INDEX mail_jobs_undigested ON mail_jobs (platform, user_id, created_at) WHERE digested_at IS NULL;

-- The Microsoft accounts users linked to have their Outlook mail answered. The access token is kept as well, unlike
-- Google's: Microsoft may rotate the refresh token on every refresh, so refreshing on every call would race between
-- requests.
CREATE TABLE microsoft_links (
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	-- The mailbox's address.
	email TEXT NOT NULL CHECK (email <> ''),
	-- The Entra tenant the account belongs to.
	tenant_id TEXT NOT NULL CHECK (tenant_id <> ''),
	-- AES-GCM ciphertexts under a key derived from the MICROSOFT_TOKEN_KEY secret, so that a leaked database alone does
	-- not give access to anyone's mail.
	refresh_token TEXT NOT NULL CHECK (refresh_token <> ''),
	access_token TEXT NOT NULL CHECK (access_token <> ''),
	-- Unix epoch milliseconds.
	access_expires_at INTEGER NOT NULL,
	-- The scopes Microsoft granted, space-separated as in its token response.
	scopes TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, user_id),
	FOREIGN KEY (platform, user_id) REFERENCES user_links (platform, user_id) ON DELETE CASCADE
);

-- The IMAP mailboxes users registered to have their mail answered, signed in to with a password (an app password).
CREATE TABLE imap_accounts (
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	host TEXT NOT NULL CHECK (host <> ''),
	port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
	username TEXT NOT NULL CHECK (username <> ''),
	-- AES-GCM ciphertext under a key derived from the IMAP_TOKEN_KEY secret.
	password TEXT NOT NULL CHECK (password <> ''),
	-- The folder drafts are saved in; NULL to find it by its special-use flag (\Drafts).
	drafts_folder TEXT CHECK (drafts_folder <> ''),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, user_id),
	FOREIGN KEY (platform, user_id) REFERENCES user_links (platform, user_id) ON DELETE CASCADE
);
