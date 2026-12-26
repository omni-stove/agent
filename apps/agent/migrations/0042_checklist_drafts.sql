-- Deleting checklist templates and confirming them before they take effect (src/checklists/).

-- A deleted template is kept, as the checklists started from it refer to it and go on to their end; it no longer
-- starts any, and its name is free for a new one.
ALTER TABLE checklist_templates ADD COLUMN deleted_at INTEGER;

DROP INDEX checklist_templates_name;

CREATE UNIQUE INDEX checklist_templates_name ON checklist_templates (platform, name COLLATE NOCASE)
	WHERE deleted_at IS NULL;

DROP INDEX checklist_templates_trigger;

CREATE INDEX checklist_templates_trigger ON checklist_templates (platform, trigger_kind) WHERE deleted_at IS NULL;

-- A template, or a change of one, an admin asked for in a thread and that takes effect only once an admin presses the
-- confirmation card's button.
--
-- status moves pending → applying (a button was pressed and is being applied; only one press gets there) → applied (the template was registered or changed), discarded (the card's やめる) or failed
-- (it could no longer be applied, e.g. the name was taken or the template changed meanwhile).
CREATE TABLE checklist_template_drafts (
	id INTEGER PRIMARY KEY,
	platform TEXT NOT NULL CHECK (platform = 'slack'),
	-- The template it changes; NULL for a new one.
	template_id INTEGER REFERENCES checklist_templates (id),
	-- The template's updated_at when the change was drafted, so that a change drafted over an older version is not
	-- applied over a newer one.
	base_updated_at INTEGER,
	-- The whole template as it is to be, as a JSON object of NewChecklistTemplate without platform and createdBy.
	content TEXT NOT NULL CHECK (json_valid(content) AND json_type(content) = 'object'),
	requested_by TEXT NOT NULL CHECK (requested_by <> ''),
	-- The Chat SDK thread the card is posted in.
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applying', 'applied', 'discarded', 'failed')),
	-- Who pressed the button that ended it, and the template it registered or changed.
	settled_by TEXT CHECK (settled_by <> ''),
	result_template_id INTEGER REFERENCES checklist_templates (id),
	-- Why it failed, as shown to the admin.
	failure TEXT,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	CHECK ((template_id IS NULL) = (base_updated_at IS NULL)),
	CHECK ((settled_by IS NULL) = (status = 'pending')),
	CHECK ((result_template_id IS NOT NULL) = (status = 'applied')),
	CHECK ((failure IS NOT NULL) = (status = 'failed'))
);
