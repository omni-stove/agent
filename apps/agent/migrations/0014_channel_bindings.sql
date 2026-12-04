-- The channels' bindings to repos, formerly apps/agent/config/channels.json bundled into the Worker. Binding a
-- channel then took a pull request, its merge and a deploy; kept here, `link_channel` binds it at once. Only the
-- agent's admins may bind, as they alone could ask for that pull request.
--
-- repo is kept as typed when bound, not NOCASE, as threads.repo is compared with it.
CREATE TABLE channel_bindings (
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	repo TEXT NOT NULL CHECK (repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'),
	-- The Sentry project that reports the repo's errors; set by hand, as no tool asks for it.
	sentry_org TEXT,
	sentry_project TEXT,
	-- The language of the channel's own posts; NULL for Japanese. Set by hand, as no tool asks for it.
	locale TEXT,
	-- The GitHub login of the person who bound it; NULL for the bindings carried over from channels.json.
	bound_by TEXT,
	bound_at INTEGER NOT NULL,
	PRIMARY KEY (platform, channel_id),
	CHECK ((sentry_org IS NULL) = (sentry_project IS NULL))
);

-- Who bound, rebound or unbound which channel, as the git history of channels.json told before.
CREATE TABLE channel_binding_events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	action TEXT NOT NULL CHECK (action IN ('bind', 'unbind')),
	-- The repo bound to; NULL for an unbinding.
	repo TEXT,
	-- The repo bound before; NULL for a channel that was not bound.
	previous_repo TEXT,
	actor TEXT NOT NULL CHECK (actor <> ''),
	at INTEGER NOT NULL,
	CHECK ((action = 'bind') = (repo IS NOT NULL)),
	CHECK (action = 'bind' OR previous_repo IS NOT NULL)
);

INSERT INTO channel_bindings (platform, channel_id, repo, bound_at) VALUES
	('slack', 'C0CMTMT8U78', 'omni-stove/stock-signals', 0),
	('slack', 'C0CN77KRAGN', 'omni-stove/agent', 0),
	('slack', 'C0CNQ1XGN0G', 'omni-stove/shooter', 0),
	('slack', 'C0CN77SNMPY', 'omni-stove/game-kit', 0),
	('slack', 'C0CMTMB05D4', 'omni-stove/manga-name', 0),
	('slack', 'C0CME9LGAEB', 'omni-stove/novel-kit', 0);
