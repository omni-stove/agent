-- issue-worker's usage is read when its run's `workflow_run.completed` arrives, which a manual redelivery repeats,
-- so each attempt of a run is kept at most once. The planner's usage arrives without its attempt and keeps NULL,
-- which the index leaves out: a re-run of the planner spends its usage again under the same run ID.
ALTER TABLE llm_usage ADD COLUMN run_attempt INTEGER CHECK (run_attempt IS NULL OR (run_attempt > 0 AND run_id IS NOT NULL));

CREATE UNIQUE INDEX llm_usage_run_attempt ON llm_usage (source, run_id, run_attempt) WHERE run_attempt IS NOT NULL;
