-- The freee accounts users linked to file expense applications as themselves, each bound to the one company
-- (事業所) the user chose on freee's consent screen. Only registered users can link one, and unregistering a user
-- drops their link.
CREATE TABLE freee_links (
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
	PRIMARY KEY (platform, user_id),
	FOREIGN KEY (platform, user_id) REFERENCES user_links (platform, user_id) ON DELETE CASCADE
);
