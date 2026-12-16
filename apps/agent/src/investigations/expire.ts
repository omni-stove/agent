import { investigatorRunsUrl } from "./dispatch";
import { investigationWords } from "./messages";
import { type InvestigationSettledListener, tellSettled } from "./settled";
import type { InvestigationRecord, InvestigationStore } from "./store";
import type { InvestigationPoster } from "./webhook";

/** How long after its dispatch a question without a result is reported as unanswered. */
export const INVESTIGATION_TIMEOUT_MS = 15 * 60 * 1000;

/** What {@link timeOutInvestigations} did, for the log. */
export interface InvestigationTimeOutReport {
	/** The questions moved to `timed_out`, oldest first. */
	timedOut: InvestigationRecord[];
	/** Those of `timedOut` whose thread could not be told; each is logged. */
	unposted: InvestigationRecord[];
}

/**
 * Finds the questions dispatched {@link INVESTIGATION_TIMEOUT_MS} or more ago whose result has not come, moves them to
 * `timed_out`, and posts in each one's thread, in its language, that it could not be answered, with the page of the
 * repo's investigator.yml runs. No model is involved.
 *
 * Meant to run every few minutes from the Worker's Cron Trigger. A question is moved before its thread is told, so
 * that two sweeps at once tell it once; a post that fails is logged and not retried. A result that comes after this
 * still posts its answer (see `investigationsWebhook`).
 *
 * After each question's post, `onSettled`, when given, is told it timed out; as the post is not retried, it is told
 * even when the post failed. Its failure is logged and does not stop the sweep.
 *
 * @param deps `now` is Unix epoch milliseconds, defaulting to `Date.now`.
 * @throws If D1 fails.
 * @feature ask_repo
 */
export async function timeOutInvestigations(deps: {
	store: Pick<InvestigationStore, "timeOut">;
	poster: InvestigationPoster;
	now?: () => number;
	onSettled?: InvestigationSettledListener;
}): Promise<InvestigationTimeOutReport> {
	const now = (deps.now ?? Date.now)();
	const timedOut = await deps.store.timeOut(now - INVESTIGATION_TIMEOUT_MS);
	const unposted: InvestigationRecord[] = [];
	for (const investigation of timedOut) {
		const words = investigationWords(investigation.locale);
		try {
			await deps.poster.post(
				investigation.threadId,
				words.timedOut(
					investigation.repo,
					INVESTIGATION_TIMEOUT_MS / 60_000,
					investigatorRunsUrl(investigation.repo),
				),
			);
		} catch (error) {
			unposted.push(investigation);
			console.error(
				`the investigation ${investigation.id} of ${investigation.repo} timed out, but ${investigation.threadId} could not be told`,
				error,
			);
		}
		await tellSettled(deps.onSettled, {
			outcome: "timed_out",
			investigation,
		});
	}
	return { timedOut, unposted };
}
