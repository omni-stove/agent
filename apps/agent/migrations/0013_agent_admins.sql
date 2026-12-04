-- The agent's admins appointed in chat by a root admin (a platform's own admin, or one in TEAMS_ADMINS). Root admins
-- are not kept here: they are asked of the platform each time, so that one who loses the platform's role loses it here.
CREATE TABLE agent_admins (
	platform TEXT NOT NULL,
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	granted_by_platform TEXT NOT NULL,
	granted_by_user_id TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	PRIMARY KEY (platform, user_id)
);
