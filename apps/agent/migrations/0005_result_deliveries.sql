-- The workflows' results (POST /webhooks/results) handed to the threads. post-json may send the same result again
-- (a retried step, or GitHub re-running the job that sends it), and the thread would then tell it twice; a result
-- whose key is here is answered as a duplicate instead. A re-run of the whole workflow raises run_attempt, so its
-- result is delivered as a new one.
--
-- The values are the GitHub Actions OIDC token's claims, not the body's, as only the token is signed by GitHub.
CREATE TABLE result_deliveries (
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	run_id TEXT NOT NULL CHECK (run_id <> '' AND run_id NOT GLOB '*[^0-9]*'),
	run_attempt INTEGER NOT NULL CHECK (run_attempt > 0),
	kind TEXT NOT NULL CHECK (kind <> ''),
	delivered_at INTEGER NOT NULL,
	PRIMARY KEY (repo, run_id, run_attempt, kind)
);
