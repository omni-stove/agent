-- The links of connect_links also link a Microsoft account (`microsoftMailConnectUrl`), for its Outlook mailbox.
--
-- SQLite cannot change a CHECK constraint, so connect_links is rebuilt with its rows; nothing references it.

CREATE TABLE connect_links_new (
	id TEXT PRIMARY KEY CHECK (id <> ''),
	service TEXT NOT NULL CHECK (service IN ('google', 'freee', 'microsoft')),
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	user_name TEXT CHECK (user_name <> ''),
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL,
	used_at INTEGER
);

INSERT INTO connect_links_new (id, service, platform, user_id, user_name, created_at, expires_at, used_at)
	SELECT id, service, platform, user_id, user_name, created_at, expires_at, used_at FROM connect_links;

DROP TABLE connect_links;

ALTER TABLE connect_links_new RENAME TO connect_links;

CREATE INDEX connect_links_expires_at ON connect_links (expires_at);
