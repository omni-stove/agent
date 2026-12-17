-- What the replies (src/mail-replies/) keep so that a message moved on by several processes, one after a crash of
-- another, neither posts twice nor fails without being told.

-- How many times moving the message on failed for a reason that may pass; past a limit it ends at failed.
ALTER TABLE mail_jobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0);

-- The posts begun for the message, as space-separated keys (e.g. 'summary draft'). A key is written before its post
-- is sent, so that a process taking over after a crash does not send it again. It names the post, never its text.
ALTER TABLE mail_jobs ADD COLUMN posts TEXT NOT NULL DEFAULT '' CHECK (posts NOT GLOB '*  *' AND posts = trim(posts));

-- When the owner was told that their mailbox could not be read for the watch; NULL when it was read since. They are
-- told once until it can be read again.
ALTER TABLE mail_watches ADD COLUMN unavailable_at INTEGER;
