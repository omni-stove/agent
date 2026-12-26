-- The Google Drive folders the agent's admins registered, the only places documents are searched in
-- (src/document-search/store.ts). Excerpts of what is found are posted to public channels, so a document seen by
-- the person searching alone is not searched unless it sits under a folder an admin chose to open.

-- One row per platform and folder: the admins who may register are those of the platform.
CREATE TABLE document_folders (
	platform TEXT NOT NULL,
	-- The Drive ID of the folder, or of the shared drive when its root is registered.
	folder_id TEXT NOT NULL,
	-- The folder's name as Drive gave it when it was registered.
	name TEXT NOT NULL,
	-- The shared drive the folder is in, which the search is narrowed to; NULL for a folder in someone's My Drive.
	drive_id TEXT,
	-- The platform's user ID of the admin who registered it.
	added_by TEXT NOT NULL,
	-- Unix epoch milliseconds.
	created_at INTEGER NOT NULL,
	PRIMARY KEY (platform, folder_id)
);
