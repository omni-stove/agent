-- The stalled pull requests (CI Gate's comment that it left a PR for a person) told to the repo's bound channels
-- because no thread follows the PR, such as one opened by hand. CI Gate upserts one comment and GitHub delivers
-- every edit of it, and a delivery may be sent again; a notice whose key is here is not posted again. A later run
-- that stalls the PR again (after a push) has another run_id and is posted.
--
-- run_id is the run named in the comment, or `comment-<id>` when the comment names none.
CREATE TABLE stall_notices (
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	pr_number INTEGER NOT NULL CHECK (pr_number > 0),
	run_id TEXT NOT NULL CHECK (run_id <> ''),
	notified_at INTEGER NOT NULL,
	PRIMARY KEY (repo, pr_number, run_id)
);
