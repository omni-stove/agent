-- The drafts of a release's demo video that release-demo.yml uploaded, each posted to a channel bound to its repo
-- as a card a person publishes, remakes or discards. The buttons only write here and dispatch release-demo.yml,
-- without the model.
--
-- status moves drafted → publishing → published, drafted → discarding → discarded, or drafted → remaking (waiting
-- for what to change in the card's thread) → regenerating (dispatched again with those instructions). A draft that
-- comes back from regenerating moves its predecessor to discarding; a remake that fails or finds nothing moves it
-- back to drafted, as does a publish or a discard that fails. decided_by is the GitHub login of who last moved it
-- out of drafted.
--
-- urls, script, prs and fallbacks are the webhook's own JSON, kept to draw the card again; published_urls is set
-- once published.
CREATE TABLE release_demos (
	draft_id TEXT PRIMARY KEY CHECK (length(draft_id) = 32 AND draft_id NOT GLOB '*[^0-9a-f]*'),
	repo TEXT NOT NULL COLLATE NOCASE CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	product TEXT NOT NULL,
	version TEXT NOT NULL,
	range_base TEXT NOT NULL,
	range_head TEXT NOT NULL,
	previous_draft_id TEXT CHECK (previous_draft_id <> ''),
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	status TEXT NOT NULL DEFAULT 'drafted'
		CHECK (status IN ('drafted', 'publishing', 'published', 'remaking', 'regenerating', 'discarding', 'discarded')),
	urls TEXT NOT NULL,
	script TEXT NOT NULL,
	prs TEXT NOT NULL,
	fallbacks TEXT NOT NULL,
	published_urls TEXT,
	run_url TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	decided_at INTEGER,
	decided_by TEXT CHECK (decided_by <> ''),
	CHECK ((status = 'drafted') = (decided_by IS NULL)),
	CHECK ((status = 'published') = (published_urls IS NOT NULL))
);

-- Every conversation turn looks up whether its thread is a demo card's thread, and lists are per repo.
CREATE INDEX release_demos_thread ON release_demos (thread_id, created_at);

CREATE INDEX release_demos_repo ON release_demos (repo, created_at);
