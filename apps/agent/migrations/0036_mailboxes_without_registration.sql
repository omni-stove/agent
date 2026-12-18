-- The Outlook and IMAP mailboxes no longer reference user_links, as the Google and freee links stopped doing in
-- 0011_links_without_registration.sql: only what reads the repository needs a GitHub login, so a mailbox can be linked
-- without one, and removing the GitHub registration keeps it.
--
-- SQLite cannot drop a foreign key, so each table is rebuilt. No other table references these two, so dropping them
-- cuts no reference.

CREATE TABLE microsoft_links_new (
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
	PRIMARY KEY (platform, user_id)
);

INSERT INTO microsoft_links_new (platform, user_id, email, tenant_id, refresh_token, access_token, access_expires_at, scopes, created_at, updated_at)
	SELECT platform, user_id, email, tenant_id, refresh_token, access_token, access_expires_at, scopes, created_at, updated_at
	FROM microsoft_links;

DROP TABLE microsoft_links;

ALTER TABLE microsoft_links_new RENAME TO microsoft_links;

CREATE TABLE imap_accounts_new (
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
	PRIMARY KEY (platform, user_id)
);

INSERT INTO imap_accounts_new (platform, user_id, host, port, username, password, drafts_folder, created_at, updated_at)
	SELECT platform, user_id, host, port, username, password, drafts_folder, created_at, updated_at FROM imap_accounts;

DROP TABLE imap_accounts;

ALTER TABLE imap_accounts_new RENAME TO imap_accounts;
