-- The reconciliation runs only while runs has something to look at, and tells each thing once. Without these marks
-- it would tell "the workflow has not started" every five minutes for an issue whose run never comes, and never
-- stop; and it would ask GitHub about every manual issue ever filed.

-- When the reconciliation told the thread that the expected run had not started. Such a row stays expected, so
-- that a run starting late still claims it, but no longer keeps the reconciliation going. Relabelling the issue
-- clears it. Only an expected row can carry it.
ALTER TABLE runs ADD COLUMN stalled_at INTEGER CHECK (stalled_at IS NULL OR status = 'expected');

-- When the reconciliation found the parent issue closed after the manual issue was closed (closing the parent
-- itself if needed). A manual issue without it is still checked. Only a manual issue can carry it.
ALTER TABLE issue_links ADD COLUMN parent_closed_at INTEGER CHECK (parent_closed_at IS NULL OR kind = 'manual');

CREATE INDEX issue_links_unsettled_manuals ON issue_links (repo, issue_number)
	WHERE kind = 'manual' AND parent_closed_at IS NULL;
