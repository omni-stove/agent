-- Questions the agent asks people in Slack for someone, collecting their answers (src/surveys/).
--
-- No table keeps a display name, a group's members or a channel's members: they are read from Slack each time they
-- are needed, so that a rename shows and no roster is kept in D1. Only the user IDs fixed as the people asked are.

-- One question asked for one person.
--
-- status moves pending (the confirmation card waits for 送る) → sending → open → closing → closed. pending may end at
-- superseded (a newer card replaced it) or discarded (やめる); sending may end at failed; open may end at cancelled.
--
-- lease_token and lease_until mark the process sending or closing it, so that another one leaves it alone until it is
-- released or `lease_until` passes, and then takes it over.
CREATE TABLE surveys (
	id INTEGER PRIMARY KEY,
	-- Who asked for it.
	platform TEXT NOT NULL CHECK (platform = 'slack'),
	requester_id TEXT NOT NULL CHECK (requester_id <> ''),
	-- The Chat SDK thread it was asked in, where the confirmation card and the results are posted.
	thread_id TEXT NOT NULL CHECK (thread_id <> ''),
	-- The platform's ID of the confirmation card's post; NULL until it is posted.
	confirmation_message_id TEXT CHECK (confirmation_message_id <> ''),
	-- The public channel the question card is posted in.
	channel_id TEXT NOT NULL CHECK (channel_id <> ''),
	-- The question card's post and the Chat SDK thread under it, where reminders go; NULL until it is posted.
	question_message_id TEXT CHECK (question_message_id <> ''),
	question_thread_id TEXT CHECK (question_thread_id <> ''),
	question TEXT NOT NULL CHECK (question <> ''),
	answer_type TEXT NOT NULL CHECK (answer_type IN ('single', 'multiple', 'free_text')),
	-- The options as a JSON array of distinct non-empty strings, in the order shown; '[]' for free text.
	options TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(options) AND json_type(options) = 'array'),
	-- named: who answered what is shown. aggregate: only the counts are, to the requester too.
	visibility TEXT NOT NULL CHECK (visibility IN ('named', 'aggregate')),
	-- Unix epoch milliseconds, as are the other times.
	deadline_at INTEGER NOT NULL,
	-- When those not answered yet are reminded; NULL for no reminder. reminded_at is when they were.
	remind_at INTEGER,
	reminded_at INTEGER,
	-- The language of the cards and posts.
	locale TEXT NOT NULL CHECK (locale IN ('ja', 'en')),
	status TEXT NOT NULL DEFAULT 'pending' CHECK (
		status IN ('pending', 'superseded', 'discarded', 'sending', 'open', 'closing', 'closed', 'cancelled', 'failed')
	),
	lease_token TEXT CHECK (lease_token <> ''),
	lease_until INTEGER,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	-- When the question card was posted, and when it stopped taking answers (closed or cancelled).
	sent_at INTEGER,
	ended_at INTEGER,
	CHECK (answer_type = 'free_text' OR json_array_length(options) >= 2),
	CHECK (answer_type <> 'free_text' OR json_array_length(options) = 0),
	CHECK (remind_at IS NULL OR remind_at < deadline_at),
	CHECK (reminded_at IS NULL OR remind_at IS NOT NULL),
	CHECK ((question_message_id IS NULL) = (question_thread_id IS NULL)),
	CHECK (status NOT IN ('open', 'closing', 'closed', 'cancelled') OR (question_message_id IS NOT NULL AND sent_at IS NOT NULL)),
	CHECK ((ended_at IS NOT NULL) = (status IN ('closed', 'cancelled'))),
	CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
	CHECK (lease_token IS NULL OR status IN ('sending', 'closing'))
);

-- A reply in the thread finds the card waiting there to replace it.
CREATE INDEX surveys_pending_thread ON surveys (thread_id) WHERE status = 'pending';

-- The sweep reads the questions taking answers by their deadline and reminder, and those left mid-way by a process.
CREATE INDEX surveys_open ON surveys (deadline_at) WHERE status = 'open';

CREATE INDEX surveys_reminder ON surveys (remind_at) WHERE status = 'open' AND reminded_at IS NULL;

CREATE INDEX surveys_in_progress ON surveys (updated_at) WHERE status IN ('sending', 'closing');

-- Whom the requester named, as they were matched in Slack: a user group, a person, or the members of a channel. They
-- decide whether a group itself may be mentioned: only when every member of it is asked and none was taken off.
CREATE TABLE survey_recipients (
	survey_id INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
	kind TEXT NOT NULL CHECK (kind IN ('usergroup', 'user', 'channel')),
	-- Slack's ID of the group (S…), the person (U…/W…) or the channel (C…).
	recipient_id TEXT NOT NULL CHECK (recipient_id <> ''),
	PRIMARY KEY (survey_id, kind, recipient_id)
);

-- The people asked, fixed when the question is sent: one row per person, however many recipients they came from.
CREATE TABLE survey_targets (
	survey_id INTEGER NOT NULL REFERENCES surveys (id) ON DELETE CASCADE,
	user_id TEXT NOT NULL CHECK (user_id <> ''),
	-- The recipient they came from: the first one named that they belong to; NULL for one added by hand afterwards.
	via_kind TEXT CHECK (via_kind IN ('usergroup', 'user', 'channel')),
	via_id TEXT CHECK (via_id <> ''),
	-- When they were mentioned with the question; NULL until then.
	notified_at INTEGER,
	-- When they were taken off; NULL while they are asked. An answer of theirs is kept but not counted.
	removed_at INTEGER,
	PRIMARY KEY (survey_id, user_id),
	CHECK ((via_kind IS NULL) = (via_id IS NULL))
);

-- One answer per person asked; answering again overwrites it.
CREATE TABLE survey_answers (
	survey_id INTEGER NOT NULL,
	user_id TEXT NOT NULL,
	-- The options chosen, as a JSON array of their texts; NULL for free text.
	choices TEXT CHECK (choices IS NULL OR (json_valid(choices) AND json_type(choices) = 'array' AND json_array_length(choices) >= 1)),
	-- The free text answered; NULL for a choice.
	text TEXT CHECK (text <> ''),
	answered_at INTEGER NOT NULL,
	PRIMARY KEY (survey_id, user_id),
	FOREIGN KEY (survey_id, user_id) REFERENCES survey_targets (survey_id, user_id) ON DELETE CASCADE,
	CHECK ((choices IS NULL) <> (text IS NULL))
);
