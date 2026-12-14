-- What `reminder`'s `send` delivered: a post the agent made at the top level of another public channel on behalf of
-- someone in a thread (the source thread), so that the first reply to it can be told back there.
--
-- thread_id is the thread of the replies to the delivered post, on platform in channel_id; source_thread_id the
-- thread it was asked from, on the same platform; requested_by the chat user ID of who asked, on that platform.
-- locale is the source thread's language, which the notice of the reply is written in. replied_at and
-- reply_message_id are set together, when the first reply is told back to the source thread.
CREATE TABLE relays (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	platform TEXT NOT NULL CHECK (platform <> ''),
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	thread_id TEXT NOT NULL UNIQUE CHECK (thread_id <> ''),
	source_thread_id TEXT NOT NULL CHECK (source_thread_id <> ''),
	requested_by TEXT NOT NULL CHECK (requested_by <> ''),
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	created_at INTEGER NOT NULL,
	replied_at INTEGER,
	reply_message_id TEXT CHECK (reply_message_id <> ''),
	CHECK ((replied_at IS NULL) = (reply_message_id IS NULL))
);
