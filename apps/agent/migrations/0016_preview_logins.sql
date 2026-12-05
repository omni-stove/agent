-- How to sign in to each repo's preview deployments before the screenshots, formerly the PREVIEW_LOGINS secret. As
-- a secret, adding a repo rewrote the whole JSON, passwords and all; kept here, an admin sets one repo's in chat.
-- fields holds the values typed into the form, so it is AES-GCM encrypted with PREVIEW_LOGIN_KEY
-- (src/preview/logins.ts); the selectors and paths are not secret.
CREATE TABLE preview_logins (
	repo TEXT PRIMARY KEY COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	login_path TEXT NOT NULL CHECK (login_path GLOB '/*' AND login_path NOT GLOB '//*'),
	submit TEXT NOT NULL CHECK (submit <> ''),
	fields TEXT NOT NULL CHECK (fields <> ''),
	-- The GitHub login of the person who set it.
	updated_by TEXT NOT NULL CHECK (updated_by <> ''),
	updated_at INTEGER NOT NULL
);

-- A sign-in `set_preview_login` was asked for, whose values are still to be typed into a modal: the values are
-- never written in the thread, where everyone in the channel would read them. Taken by the modal's submit, and
-- unusable after a day, as the platforms forget the modal's button by then.
CREATE TABLE preview_login_drafts (
	id TEXT PRIMARY KEY,
	repo TEXT NOT NULL CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	login_path TEXT NOT NULL CHECK (login_path GLOB '/*' AND login_path NOT GLOB '//*'),
	submit TEXT NOT NULL CHECK (submit <> ''),
	-- A JSON array of the CSS selectors of the fields whose values the modal asks.
	selectors TEXT NOT NULL CHECK (json_valid(selectors) AND json_type(selectors) = 'array'),
	created_at INTEGER NOT NULL
);
