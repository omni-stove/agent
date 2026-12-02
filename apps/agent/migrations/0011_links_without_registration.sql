-- The Google and freee links no longer reference user_links: whether someone may use the agent is decided by
-- their membership of the workspace, guild or tenant, and registering a GitHub login is a link of its own that
-- only the repository's tools need. Removing the GitHub registration therefore keeps the other links, and they
-- can be made without one.
--
-- SQLite cannot drop a foreign key, so each table is rebuilt: a new table is created, the rows are copied, the
-- old table is dropped and the new one takes its name. No other table references these two, so dropping them
-- cuts no reference.

CREATE TABLE google_links_new (
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	google_email TEXT NOT NULL CHECK (google_email <> ''),
	-- AES-GCM ciphertext under a key derived from the GOOGLE_TOKEN_KEY secret, so that a leaked database alone does
	-- not give access to anyone's Drive.
	refresh_token TEXT NOT NULL CHECK (refresh_token <> ''),
	-- The scopes Google granted, space-separated as in its token response.
	scopes TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, user_id)
);

INSERT INTO google_links_new (platform, user_id, google_email, refresh_token, scopes, created_at, updated_at)
	SELECT platform, user_id, google_email, refresh_token, scopes, created_at, updated_at FROM google_links;

DROP TABLE google_links;

ALTER TABLE google_links_new RENAME TO google_links;

CREATE TABLE freee_links_new (
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	freee_user_id INTEGER NOT NULL,
	freee_email TEXT NOT NULL CHECK (freee_email <> ''),
	company_id INTEGER NOT NULL,
	company_name TEXT NOT NULL,
	-- AES-GCM ciphertexts under a key derived from the FREEE_TOKEN_KEY secret, so that a leaked database alone does
	-- not let anyone file to a user's company. The access token is kept as well, unlike Google's: a freee refresh
	-- token is single-use, so refreshing on every call would rotate it on every call and race between requests.
	refresh_token TEXT NOT NULL CHECK (refresh_token <> ''),
	access_token TEXT NOT NULL CHECK (access_token <> ''),
	access_expires_at INTEGER NOT NULL,
	-- freee expires a refresh token 90 days after it was issued, so this tells how long the link lasts unused.
	refresh_issued_at INTEGER NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, user_id)
);

INSERT INTO freee_links_new (platform, user_id, freee_user_id, freee_email, company_id, company_name, refresh_token, access_token, access_expires_at, refresh_issued_at, created_at, updated_at)
	SELECT platform, user_id, freee_user_id, freee_email, company_id, company_name, refresh_token, access_token, access_expires_at, refresh_issued_at, created_at, updated_at
	FROM freee_links;

DROP TABLE freee_links;

ALTER TABLE freee_links_new RENAME TO freee_links;
