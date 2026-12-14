-- The proposer runs whose result POST /webhooks/proposals took. proposer.yml may send the same result again (a
-- retried step, or GitHub re-running the job that sends it), and every proposal would then be filed and carded
-- again; a run whose key is here is answered as a duplicate instead. The run is recorded before anything is filed,
-- so that two deliveries at once cannot both file it; it is taken off again only when nothing was filed.
--
-- run_id is the body's, which the signature with AGENT_WEBHOOK_SECRET vouches for.
CREATE TABLE proposer_runs (
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	run_id TEXT NOT NULL CHECK (run_id <> ''),
	received_at INTEGER NOT NULL,
	PRIMARY KEY (repo, run_id)
);

-- A proposal rejected without its reason (`rejecting`) counts as unanswered and expires as a `proposed` one does.
DROP INDEX proposals_unanswered;
CREATE INDEX proposals_unanswered ON proposals (repo, created_at) WHERE status IN ('proposed', 'rejecting');
