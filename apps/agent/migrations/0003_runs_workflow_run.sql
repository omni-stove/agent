-- runs move on the agent App's own webhook instead of the workflows' run_started / run_finished notifications:
-- issues.labeled makes a row expected, workflow_run.requested / in_progress makes it running, workflow_run.completed
-- makes it finished. run_id keeps meaning the GitHub Actions run ID, which is workflow_run.id.
--
-- The columns are added rather than the table rebuilt so that the rows written from notifications stay as they
-- are; they are all NULL in those rows, so each CHECK only constrains its own column.

-- The run's display_title (the caller's run-name, e.g. `issue-worker #12`), which is how a workflow_run is matched
-- to its issue and workflow. NULL while expected and for rows recorded from a notification.
ALTER TABLE runs ADD COLUMN display_title TEXT CHECK (display_title <> '');

-- workflow_run.run_attempt. A re-run keeps the run ID and sends requested again with a higher attempt, which must
-- reopen the finished row rather than be taken for a late duplicate of the first attempt's events.
ALTER TABLE runs ADD COLUMN run_attempt INTEGER CHECK (run_attempt > 0);

-- workflow_run.conclusion of the completed event. NULL until finished, and for rows finished from a notification.
ALTER TABLE runs ADD COLUMN conclusion TEXT CHECK (
	conclusion IN (
		'success', 'failure', 'cancelled', 'skipped', 'neutral', 'timed_out', 'action_required', 'stale',
		'startup_failure'
	)
);
