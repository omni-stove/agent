-- What each person set for themself (src/settings/user-settings.ts), whether or not they registered a GitHub login.
CREATE TABLE user_settings (
	platform TEXT NOT NULL CHECK (platform <> ''),
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	-- An IANA time zone name, such as America/New_York.
	time_zone TEXT NOT NULL CHECK (time_zone <> ''),
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, user_id)
);

-- The requester's time zone when they asked, which the question's deadline is shown in. Every question asked before
-- was read and shown in JST.
ALTER TABLE surveys ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'Asia/Tokyo' CHECK (time_zone <> '');
