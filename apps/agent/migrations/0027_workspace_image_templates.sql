-- Image templates belong to the whole workspace rather than to one channel, so that every channel picks from the same
-- ones. A deployment serves one workspace per platform, so the platform alone tells the workspace.
CREATE TABLE image_templates_next (
	platform TEXT NOT NULL CHECK (platform <> ''),
	name TEXT NOT NULL COLLATE NOCASE CHECK (name <> ''),
	-- image_use and aspect are the IDs of src/images/uses.ts, NULL for one the template leaves open. They
	-- are not checked here, so that adding a use takes no migration.
	image_use TEXT,
	description TEXT CHECK (description <> ''),
	aspect TEXT,
	-- The platform's user ID of who saved or last changed it.
	updated_by TEXT NOT NULL CHECK (updated_by <> ''),
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, name),
	CHECK (image_use IS NOT NULL OR description IS NOT NULL OR aspect IS NOT NULL)
);

-- Of the templates that channels gave the same name, the oldest keeps it and the others get their channel's ID behind
-- it, cut so that the name stays within the 50 characters `image_template` takes. Templates no longer name a
-- purpose: the framing and the shape that one stood for go into the template itself.
INSERT INTO image_templates_next (platform, name, image_use, description, aspect, updated_by, updated_at)
SELECT
	platform,
	CASE ROW_NUMBER() OVER (PARTITION BY platform, name COLLATE NOCASE ORDER BY updated_at, channel_id)
		WHEN 1 THEN name
		ELSE substr(name, 1, 30) || ' ' || channel_id
	END,
	image_use,
	NULLIF(CASE
		WHEN purpose = 'standing' THEN 'Character standing art. A single character, full body from head to toe, standing, on a plain solid background.'
		WHEN purpose = 'turnaround' THEN 'Character turnaround sheet. The same character shown full body from the front, the side and the back, side by side at the same scale, on a plain white background.'
		WHEN purpose = 'expressions' THEN 'Character expression sheet. The same character''s head and shoulders in a grid, each with a different facial expression, on a plain background.'
		WHEN purpose = 'icon' THEN 'Character icon. A single character''s head and shoulders, facing the viewer, centered, on a plain background.'
		WHEN purpose = 'scenery' THEN 'Background art. Outdoor scenery only, no people, wide shot.'
		WHEN purpose = 'interior' THEN 'Background art. An interior only, no people, wide shot.'
		WHEN purpose = 'object' THEN 'Item art. A single object, centered and wholly visible, on a plain solid background.'
		WHEN purpose = 'object_views' THEN 'Item design sheet. The same object shown from the front, the side and the back, side by side at the same scale, on a plain white background.'
		ELSE ''
	END || CASE WHEN purpose IS NULL OR description IS NULL THEN '' ELSE char(10, 10) END || COALESCE(description, ''), ''),
	COALESCE(aspect, CASE purpose
		WHEN 'standing' THEN 'portrait'
		WHEN 'turnaround' THEN 'landscape'
		WHEN 'expressions' THEN 'square'
		WHEN 'icon' THEN 'square'
		WHEN 'scenery' THEN 'landscape'
		WHEN 'interior' THEN 'landscape'
		WHEN 'object' THEN 'square'
		WHEN 'object_views' THEN 'landscape'
	END),
	updated_by, updated_at
FROM image_templates;

DROP TABLE image_templates;
ALTER TABLE image_templates_next RENAME TO image_templates;

-- The template a channel draws with when a request names none.
CREATE TABLE channel_image_template_defaults (
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	template TEXT NOT NULL COLLATE NOCASE,
	-- The platform's user ID of who set it.
	updated_by TEXT NOT NULL CHECK (updated_by <> ''),
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, channel_id)
);
