import { REFIX_COMMIT_MESSAGE } from "../decisions/github-asks";
import type { OpenPullRequest } from "../types";

/**
 * Where an open pull request stands, most urgent first.
 *
 * - `conflict`: it conflicts with its base, by GitHub or by CI Gate's comment newer than its head commit.
 * - `fix_gave_up`: CI Gate commented, after its head commit, that its autofix gave up.
 * - `refixing`: its head is the empty commit of 「修正をやり直す」, its checks are still running or not yet reported,
 *   and CI Gate has not given up on it again.
 * - `ci_failing` / `ci_running`: its head commit's checks failed / are running.
 * - `changes_requested`: a reviewer asked for changes.
 * - `draft`: a draft that is none of the above.
 * - `approved`: approved, with its checks passing or absent.
 * - `review_waiting`: anything else, waiting for review or merge.
 */
export type PullRequestCondition =
	| "conflict"
	| "fix_gave_up"
	| "refixing"
	| "ci_failing"
	| "ci_running"
	| "changes_requested"
	| "draft"
	| "approved"
	| "review_waiting";

const ORDER: readonly PullRequestCondition[] = [
	"conflict",
	"fix_gave_up",
	"refixing",
	"ci_failing",
	"ci_running",
	"changes_requested",
	"draft",
	"approved",
	"review_waiting",
];

/** The emoji and Japanese label of each condition, as the card and the tool's output show it. */
export const CONDITION_LABELS: Record<PullRequestCondition, string> = {
	conflict: "🔴 コンフリクトで止まっている",
	fix_gave_up: "🔴 自動修正で直らず止まっている",
	refixing: "🔄 修正をやり直している",
	ci_failing: "🟠 CI が失敗（自動修正を待っている）",
	ci_running: "⏳ CI 実行中",
	changes_requested: "🟠 変更を求められている",
	draft: "📝 draft",
	approved: "✅ 承認済み",
	review_waiting: "👀 レビュー待ち",
};

/**
 * Decides where `pull` stands from what GitHub and CI Gate say of it.
 *
 * CI Gate's comment counts only when written at or after the head commit: a push since then (CI Gate's own fix, a
 * person's, or 「修正をやり直す」) means it is being worked on again.
 */
export function conditionOf(pull: OpenPullRequest): PullRequestCondition {
	const stall =
		pull.stalled !== null && pull.stalled.at >= pull.headCommittedAt
			? pull.stalled.stall
			: null;
	if (stall === "conflict") {
		return "conflict";
	}
	if (stall === "fix_gave_up") {
		return "fix_gave_up";
	}
	if (
		pull.headMessage === REFIX_COMMIT_MESSAGE &&
		(pull.checks === "pending" || pull.checks === null)
	) {
		return "refixing";
	}
	if (pull.mergeable === "conflicting") {
		return "conflict";
	}
	if (pull.checks === "failure") {
		return "ci_failing";
	}
	if (pull.checks === "pending") {
		return "ci_running";
	}
	if (pull.reviewDecision === "changes_requested") {
		return "changes_requested";
	}
	if (pull.draft) {
		return "draft";
	}
	return pull.reviewDecision === "approved" ? "approved" : "review_waiting";
}

/** Whether `condition` means the PR waits for a person and 「修正をやり直す」 may get it moving. */
export function isStuck(condition: PullRequestCondition): boolean {
	return condition === "conflict" || condition === "fix_gave_up";
}

/**
 * Whether 「修正をやり直す」 can be offered on `pull`: it is stuck, and its head branch is in its own repo, where
 * the App can push.
 */
export function canRefix(pull: OpenPullRequest): boolean {
	return !pull.crossRepository && isStuck(conditionOf(pull));
}

/** Sorts pull requests most urgent first, keeping GitHub's order (most recently updated first) within a condition. */
export function byUrgency(
	pulls: readonly OpenPullRequest[],
): OpenPullRequest[] {
	return pulls
		.map((pull, index) => ({
			pull,
			index,
			rank: ORDER.indexOf(conditionOf(pull)),
		}))
		.sort((a, b) => a.rank - b.rank || a.index - b.index)
		.map(({ pull }) => pull);
}
