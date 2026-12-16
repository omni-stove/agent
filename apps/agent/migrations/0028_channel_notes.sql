-- What a channel asked the agent to keep in mind, such as where its minutes go (src/channel-notes/store.ts). In D1
-- rather than the thread Agent's SQLite, as a note is read from the channel's other threads. Keyed by the channel
-- alone, so that a channel bound to no repo has notes too.
CREATE TABLE channel_notes (
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	-- Counted per channel from 1, taken from channel_note_counters.
	number INTEGER NOT NULL CHECK (number > 0),
	body TEXT NOT NULL CHECK (body <> ''),
	-- The platform's user IDs of who wrote it and who last changed it.
	created_by TEXT NOT NULL CHECK (created_by <> ''),
	updated_by TEXT NOT NULL CHECK (updated_by <> ''),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (platform, channel_id, number)
);

-- The last number each channel gave a note. Kept apart from channel_notes so that a deleted note's number, even the
-- highest one, is never given again: a post that still names it must not reach another note.
CREATE TABLE channel_note_counters (
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	last_number INTEGER NOT NULL CHECK (last_number > 0),
	PRIMARY KEY (platform, channel_id)
);
