import type { RunLedger, RunRecord } from "../types";

/**
 * Wraps `ledger` so that `watch` is called whenever a write leaves a run active (`expected` or `running`), for
 * the ingress Agent to start the reconciliation (`scheduleEvery`, which is idempotent). Pass the result to the
 * result and GitHub webhooks as their ledger.
 *
 * A failing `watch` is logged and the write's record is returned as usual: the webhook has already recorded the
 * run, and failing it would keep the event from its thread, while GitHub does not redeliver by itself. The next
 * write of an active run calls `watch` again.
 *
 * @param ledger The ledger to write to (D1's `runs`).
 * @param watch Starts the reconciliation.
 */
export function watchedLedger(
	ledger: RunLedger,
	watch: () => Promise<void>,
): RunLedger {
	const watched = async (record: RunRecord): Promise<RunRecord> => {
		if (record.status !== "finished") {
			try {
				await watch();
			} catch (error) {
				console.error(
					`starting the reconciliation for ${record.workflow} on ${record.repo}#${record.issueNumber} failed`,
					error,
				);
			}
		}
		return record;
	};
	return {
		expect: async (input) => watched(await ledger.expect(input)),
		start: async (input) => watched(await ledger.start(input)),
		finish: (input) => ledger.finish(input),
		find: (runId) => ledger.find(runId),
		active: () => ledger.active(),
		activeCount: () => ledger.activeCount(),
		markStalled: (input) => ledger.markStalled(input),
	};
}
