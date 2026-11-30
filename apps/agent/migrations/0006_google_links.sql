-- The Google accounts users linked to read Drive materials with their own permissions. Only registered users can
-- link one, and unregistering a user drops their link, so that a user who lost access stops reading through it.
CREATE TABLE google_links (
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
	PRIMARY KEY (platform, user_id),
	FOREIGN KEY (platform, user_id) REFERENCES user_links (platform, user_id) ON DELETE CASCADE
);
