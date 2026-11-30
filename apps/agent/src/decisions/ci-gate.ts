import type { IssueWorkerResult } from "../results/types";
import type { DecisionOption, DecisionRecord, NeedsDecision } from "../types";

/** The option of a CI Gate decision that hands the PR back to the worker. */
export const RETRY_OPTION = "retry";

/** The option of a CI Gate decision that takes the PR over by hand; the worker is not started again. */
export const TAKE_OVER_OPTION = "take-over";

const CI_GATE_OPTIONS: DecisionOption[] = [
	{
		id: RETRY_OPTION,
		label: "再試行する",
		description:
			"worker のラベルを付け直して worker をもう一度動かし、PR を直させる",
	},
	{
		id: TAKE_OVER_OPTION,
		label: "手元で引き取る",
		description:
			"worker のラベルを外し、以降は手元で PR を直す（worker は動かさない）",
	},
];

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
 */
export function ciGateDecision(
	pr: number,
	resumeLabel: string,
): NeedsDecision {
	return {
		reason: `PR #${pr} の自動修正を規定回数試しましたが、直りませんでした。どう進めますか？`,
		options: CI_GATE_OPTIONS.map((option) => ({ ...option })),
		resume_label: resumeLabel,
	};
}

/**
 * Tells whether handing a decided decision back to GitHub starts the worker again. Only 「手元で引き取る」 on a
 * CI Gate decision does not: its label is removed and left off. A free-text answer resumes the worker, which
 * reads it from the comment.
 */
export function resumesWorker(decision: DecisionRecord): boolean {
	return !(
		decision.origin === "ci-gate" &&
		decision.answer?.optionId === TAKE_OVER_OPTION
	);
}
