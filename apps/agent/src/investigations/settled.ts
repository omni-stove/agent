import type { InvestigationRecord } from "./store";
import type { InvestigatorResult } from "./types";

/**
 * How a question asked of a repo stopped waiting, with the question as recorded after it:
 *
 * - `answered`: investigator.yml answered; `result` is its answer, whose sources are pinned at `commit`.
 * - `failed`: investigator.yml reported it could not answer; `error` is its reason, `""` when it gave none.
 * - `timed_out`: no result came in time. A result that comes later is told again as `answered` or `failed`.
 */
export type InvestigationSettlement =
	| {
			outcome: "answered";
			investigation: InvestigationRecord;
			commit: string;
			result: InvestigatorResult;
			runUrl: string;
	  }
	| {
			outcome: "failed";
			investigation: InvestigationRecord;
			error: string;
			runUrl: string;
	  }
	| { outcome: "timed_out"; investigation: InvestigationRecord };

/**
 * Told of each {@link InvestigationSettlement} after what is said of it was posted in the question's thread, by
 * `investigationsWebhook` and `timeOutInvestigations`, so that what asked the question (e.g. a mail reply) can go on.
 *
 * A rejection is logged by the caller and changes neither the post nor the webhook's response, so the listener is not
 * told again for it; it has to tolerate being told of a question it no longer waits for.
 */
export type InvestigationSettledListener = (
	settlement: InvestigationSettlement,
) => Promise<void>;

/**
 * Tells `listener`, when there is one, of `settlement`, and logs instead of throwing when it fails.
 *
 * Used by the webhook and the time-out sweep right after their post.
 */
export async function tellSettled(
	listener: InvestigationSettledListener | undefined,
	settlement: InvestigationSettlement,
): Promise<void> {
	if (listener === undefined) {
		return;
	}
	const { investigation } = settlement;
	try {
		await listener(settlement);
	} catch (error) {
		console.error(
			`the investigation ${investigation.id} of ${investigation.repo} is ${settlement.outcome}, but its listener failed`,
			error,
		);
	}
}
