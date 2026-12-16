import type { GitHubOperations, RepoName } from "../types";
import { PROPOSAL_EXPIRY_MS, type ProposalStore } from "./store";

/**
 * The comment an expired proposal's issue is closed with. It stays in Japanese, as GitHub's side is read by the
 * proposer, which takes the last comment of a closed proposal as what came of it: undecided, so not a non-goal.
 */
export const EXPIRY_COMMENT =
	"7 日返事がなかったので、未判断として閉じます。不採用ではないので、設計で採らなかった案には残しません。";

/** What {@link expireProposals} did, for the log. */
export interface ProposalExpiryReport {
	/** The proposals closed and recorded as `expired`. */
	expired: { repo: RepoName; issueNumber: number }[];
	/**
	 * The proposals whose comment or close failed; each is logged, left as it was (`proposed` or `rejecting`) and
	 * tried on the next run.
	 */
	failed: { repo: RepoName; issueNumber: number }[];
}

/**
 * Closes the proposals left waiting on a person for {@link PROPOSAL_EXPIRY_MS} (7 days): `proposed` since they
 * were posted, or `rejecting` (「不採用」 pressed, the reason never given) since that press. Each is recorded as
 * `expired`, {@link EXPIRY_COMMENT} is commented on its parent issue and the issue is closed as not planned.
 * Nothing is added to the repo's design decisions. No model is involved.
 *
 * Run by the Worker's weekday-morning Cron Trigger. The record comes first, so that a proposal adopted or given its
 * reason at the same moment is not closed under it; a comment or close that fails moves the proposal back to what
 * it was for the next run (which comments again if only the close failed). One that fails is logged and the others
 * are still closed.
 *
 * @param deps `now` (Unix epoch milliseconds) defaults to `Date.now`.
 * @throws If D1 fails.
 * @feature proposal
 */
export async function expireProposals(deps: {
	github: Pick<GitHubOperations, "commentOnIssue" | "closeIssue">;
	store: Pick<ProposalStore, "unansweredBefore" | "expire" | "unexpire">;
	now?: () => number;
}): Promise<ProposalExpiryReport> {
	const now = deps.now ?? Date.now;
	const report: ProposalExpiryReport = { expired: [], failed: [] };
	const due = await deps.store.unansweredBefore(now() - PROPOSAL_EXPIRY_MS);
	for (const proposal of due) {
		const ref = { repo: proposal.repo, issueNumber: proposal.issueNumber };
		const { status } = proposal;
		if (status !== "proposed" && status !== "rejecting") {
			continue;
		}
		if (!(await deps.store.expire({ ...ref, status }))) {
			continue;
		}
		try {
			await deps.github.commentOnIssue({
				repo: proposal.repo,
				issue: proposal.issueNumber,
				body: EXPIRY_COMMENT,
			});
			await deps.github.closeIssue({
				repo: proposal.repo,
				issue: proposal.issueNumber,
				reason: "not_planned",
			});
			report.expired.push(ref);
		} catch (error) {
			report.failed.push(ref);
			console.error(
				`closing the expired proposal ${proposal.repo}#${proposal.issueNumber} failed; it stays ${status}`,
				error,
			);
			await deps.store.unexpire(proposal);
		}
	}
	return report;
}
