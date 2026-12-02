import type { Locale } from "../i18n/locale";
import type { IssueWorkerResult } from "../results/types";
import type { NeedsDecision } from "../types";
import { decisionWords } from "./messages";

/** The option of a CI Gate decision that hands the PR back to the worker. */
export const RETRY_OPTION = "retry";

/** The option of a CI Gate decision that takes the PR over by hand; the worker is not started again. */
export const TAKE_OVER_OPTION = "take-over";

/** The worker modes of issue-worker-result.schema.json, which are also issue-worker's default trigger labels. */
export const WORKER_MODES: readonly IssueWorkerResult["mode"][] = [
	"bug",
	"implementation",
	"prototype",
	"security",
];

/**
 * Builds the decision the agent asks when CI Gate gave up its autofix on a PR: retry with the worker, or take
 * the PR over by hand. There is no recommendation, so the card has no 「任せる」: CI Gate already retried as
 * often as it was allowed, and which way to go is the user's call.
 *
 * @param pr The PR CI Gate gave up on.
 * @param resumeLabel The label that starts issue-worker on the PR's issue.
 * @param locale The thread's language, which the reason and options are written and kept in.
 */
export function ciGateDecision(
	pr: number,
	resumeLabel: string,
	locale: Locale,
): NeedsDecision {
	const words = decisionWords(locale);
	return {
		reason: words.ciGateReason(pr),
		options: [
			{ id: RETRY_OPTION, ...words.retry },
			{ id: TAKE_OVER_OPTION, ...words.takeOverAfterGiveUp },
		],
		resume_label: resumeLabel,
	};
}
