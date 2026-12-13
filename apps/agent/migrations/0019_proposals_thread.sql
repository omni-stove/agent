-- Every conversation turn looks up whether its thread is a proposal card's thread, so the lookup must not scan the
-- whole table.
CREATE INDEX proposals_thread ON proposals (thread_id);
