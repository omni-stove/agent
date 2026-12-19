-- When a process began posting a question's card and its results (src/surveys/desk.ts).
--
-- Each is set once, by the process holding the question, right before it posts. A process that takes over a question
-- left at sending or closing finds it set when the one before it may have posted already, and then does not post
-- again: Slack gives no way to tell whether a post that was not answered went out.
ALTER TABLE surveys ADD COLUMN question_posting_at INTEGER;

ALTER TABLE surveys ADD COLUMN results_posting_at INTEGER;
