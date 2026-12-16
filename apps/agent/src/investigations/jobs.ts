import type { ScheduledJobs } from "../scheduled";
import type { Env } from "../types";
import {
	type InvestigationTimeOutReport,
	timeOutInvestigations,
} from "./expire";
import { investigationStoreFor } from "./store";
import type { InvestigationPoster } from "./webhook";

/**
 * Returns the Cron Trigger's job over the Worker's D1 that tells the threads of the questions asked of a repo whose
 * answer did not come in time ({@link timeOutInvestigations}), logging the questions it timed out.
 *
 * Pass it to `runScheduled` with the other jobs from the Worker's `scheduled` handler.
 *
 * @param poster Posts in a question's thread; the ingress Agent's `postToThread` in the Worker.
 * @throws From the job, if D1 fails.
 */
export function investigationJobsFor(
	env: Env,
	poster: InvestigationPoster,
): Pick<ScheduledJobs, "timeOutInvestigations"> {
	return {
		async timeOutInvestigations(): Promise<InvestigationTimeOutReport> {
			const report = await timeOutInvestigations({
				store: investigationStoreFor(env),
				poster,
			});
			// It runs every 5 minutes, and a log line for each run with nothing to report would bury the others.
			if (report.timedOut.length > 0) {
				console.log(
					`investigations: ${report.timedOut.length} timed out, ${report.unposted.length} of them could not be told`,
				);
			}
			return report;
		},
	};
}
