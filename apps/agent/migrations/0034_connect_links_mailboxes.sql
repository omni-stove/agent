-- connect_links also carries the links of the IMAP form (src/imap/link.ts) and of the Outlook (Microsoft) link.
--
-- SQLite cannot change a CHECK constraint, so the table is rebuilt with its rows. 'microsoft' is allowed here with
-- 'imap', though nothing issues it yet, so that the Outlook link does not need another rebuild of the same table.

CREATE TABLE connect_links_new (
	id TEXT PRIMARY KEY CHECK (id <> ''),
	service TEXT NOT NULL CHECK (service IN ('google', 'freee', 'microsoft', 'imap')),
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
