-- The `survey` conversation tool lists the questions asked in its thread at every status, which
-- surveys_pending_thread (pending only) does not cover.
CREATE INDEX surveys_thread ON surveys (thread_id, id);
