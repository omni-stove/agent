-- The settings that were the env vars SLACK_ALLOW_GUESTS, DISCORD_ALLOWED_ROLES, DISCORD_ADMIN_ROLES and
-- DISABLED_TOOLS. As env vars, a change took a secret update and a deploy, and their values could not be put in the
-- public repo's wrangler.jsonc; kept here, the admins change them in chat. value is JSON, read by
-- src/settings/store.ts.
CREATE TABLE deployment_settings (
	key TEXT PRIMARY KEY CHECK (
		key IN ('slack_allow_guests', 'discord_allowed_roles', 'discord_admin_roles', 'disabled_tools')
	),
	value TEXT NOT NULL CHECK (json_valid(value)),
	-- The GitHub login of the person who set it.
	updated_by TEXT NOT NULL CHECK (updated_by <> ''),
	updated_at INTEGER NOT NULL
);

-- The tool groups turned off in one channel, in place of the deployment's disabled_tools. Kept apart from
-- channel_bindings, as a channel need not be bound to have tools turned off, and unbinding it keeps them.
CREATE TABLE channel_tool_settings (
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	-- A JSON array of the groups of src/conversation/tool-groups.ts.
	disabled_groups TEXT NOT NULL CHECK (json_valid(disabled_groups) AND json_type(disabled_groups) = 'array'),
	updated_by TEXT NOT NULL CHECK (updated_by <> ''),
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, channel_id)
);
