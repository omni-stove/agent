-- What a sent question still waits on, and whom its question card mentioned (src/surveys/desk.ts, src/surveys/poster.ts).

-- The user IDs, as a JSON array, of the people a card adding them to the open question was posted for and whose 加える
-- was not pressed yet. While any is, the question is not closed for everyone asked having answered: taking off the last
-- person who had not answered while adding another would otherwise close it before the one added is asked. It is
-- written in the statement that takes people off, and a person leaves it when they are added.
ALTER TABLE surveys ADD COLUMN awaiting_additions TEXT NOT NULL DEFAULT '[]'
	CHECK (json_valid(awaiting_additions) AND json_type(awaiting_additions) = 'array');

-- Whom the question card mentioned when it was sent, as a JSON array of {"kind", "id"}; NULL until it is sent, and for
-- the questions sent before this was kept. A rewritten card names as a group only a group in it: a person left out
-- before it was sent is kept with no recipient they came from, so the targets alone do not tell that the group itself
-- was not mentioned.
ALTER TABLE surveys ADD COLUMN question_mentions TEXT
	CHECK (question_mentions IS NULL OR (json_valid(question_mentions) AND json_type(question_mentions) = 'array'));
