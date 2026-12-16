-- What a channel draws its images with again and again, saved by name (src/images/templates.ts). In D1 rather than the
-- thread Agent's SQLite, as a template is used from the channel's other threads.
CREATE TABLE image_templates (
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	name TEXT NOT NULL COLLATE NOCASE CHECK (name <> ''),
	-- image_use, purpose and aspect are the IDs of src/images/purposes.ts, NULL for one the template leaves open. They
	-- are not checked here, so that adding a use or purpose takes no migration.
	image_use TEXT,
	purpose TEXT,
	description TEXT CHECK (description <> ''),
	aspect TEXT,
	-- The platform's user ID of who saved or last changed it.
	updated_by TEXT NOT NULL CHECK (updated_by <> ''),
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, channel_id, name),
	CHECK (purpose IS NULL OR image_use IS NOT NULL),
	CHECK (image_use IS NOT NULL OR description IS NOT NULL OR aspect IS NOT NULL)
);
