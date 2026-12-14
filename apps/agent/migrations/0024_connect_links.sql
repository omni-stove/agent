-- The links with which users link a Google or freee account (`googleConnectUrl`, `freeeConnectUrl`), each usable
-- once, so that a link passed on or opened again cannot link another person's account to the user.
--
-- id is the random ID the link's signed state carries; platform and user_id the chat user it links to, and
-- user_name the name they went by in the thread, shown on the pages before and after the consent screen (NULL when
-- the platform gave none). used_at is set when the button of the page before the consent screen is pressed, which
-- also moves expires_at to the end of the flow it starts. A row past expires_at is deleted when a new link is made.
CREATE TABLE connect_links (
	id TEXT PRIMARY KEY CHECK (id <> ''),
	service TEXT NOT NULL CHECK (service IN ('google', 'freee')),
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	user_name TEXT CHECK (user_name <> ''),
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL,
	used_at INTEGER
);

CREATE INDEX connect_links_expires_at ON connect_links (expires_at);
