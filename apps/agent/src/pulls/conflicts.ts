import { linkedIssues } from "../results/webhook";
import type {
	GitHubOperations,
	IssueThreadLink,
	IssueThreadLookup,
	OpenPullRequest,
	RepoName,
	StalledPullRequestNotice,
	ThreadGitHubEvent,
} from "../types";
import type { StallNoticeLog } from "./stall-notices";

/** How many of the repo's open PRs, most recently updated first, are checked. */
const CHECKED_PULLS = 50;

/**
 * What {@link tellConflicts} did, for the log and for scheduling the next check.
 *
 * - `told`: conflicting PRs told of, to their threads or to the bound channels.
 * - `pending`: PRs whose mergeability GitHub is still computing, which a later check should read again.
 * - `failures`: PRs whose telling failed (logged); they are tried again by the next check, as nothing is recorded.
 */
export interface ConflictReport {
	told: number;
	pending: number;
	failures: number;
}

/**
 * Tells of the open PRs of `repo` that conflict with their base and no one was told of yet, since a merge into the
 * base leaves no CI Gate comment and GitHub sends no event when a PR starts conflicting. A PR that closes issues
 * with threads is delivered to them as `pull_request_stalled` (stall `conflict`), as CI Gate's comment would be;
 * any other PR is passed to `notify` for the channels bound to the repo.
 *
 * Each PR is told once per head commit (kept in `notices` as run `conflict-<head SHA>`): a push is what resolves a
 * conflict, so a PR still conflicting after further merges is not told again. A PR whose fix is queued or running,
 * or that CI Gate already commented on after its head commit, is left alone.
 *
 * Called by the ingress Agent shortly after the GitHub webhook sees a PR merged into `repo`.
 *
 * @throws If listing the open PRs fails; a failure of one PR is logged and counted instead.
 */
export async function tellConflicts(
	deps: {
		github: Pick<
			GitHubOperations,
			"listOpenPullRequests" | "listClosingIssues"
		>;
		lookup: IssueThreadLookup;
		notices: StallNoticeLog;
		deliver: (
			issue: IssueThreadLink,
			event: ThreadGitHubEvent,
		) => Promise<void>;
		notify: (notice: StalledPullRequestNotice) => Promise<void>;
	},
	repo: RepoName,
): Promise<ConflictReport> {
	const { pulls } = await deps.github.listOpenPullRequests({
		repo,
		limit: CHECKED_PULLS,
	});
	const report: ConflictReport = { told: 0, pending: 0, failures: 0 };
	for (const pull of pulls) {
		if (pull.mergeable === "unknown") {
			report.pending++;
			continue;
		}
		if (!needsTelling(pull)) {
			continue;
		}
		const key = {
			repo,
			prNumber: pull.number,
			runId: `conflict-${pull.headSha}`,
		};
		try {
			if (await deps.notices.notified(key)) {
				continue;
			}
			await tell(deps, pull, key.runId);
			await deps.notices.record(key);
			report.told++;
		} catch (error) {
			report.failures++;
			console.error(
				`telling the conflict of ${repo}#${pull.number} failed`,
				error,
			);
		}
	}
	return report;
}

function needsTelling(pull: OpenPullRequest): boolean {
	return (
		pull.mergeable === "conflicting" &&
		!pull.fixRequested &&
		!(pull.stalled !== null && pull.stalled.at >= pull.headCommittedAt)
	);
}

async function tell(
	deps: Parameters<typeof tellConflicts>[0],
	pull: OpenPullRequest,
	runId: string,
): Promise<void> {
	const closing = await deps.github.listClosingIssues({
		repo: pull.repo,
		pull: pull.number,
	});
	const issues = await linkedIssues(
		deps.lookup,
		closing.map((issue) => ({ repo: issue.repo, issueNumber: issue.number })),
	);
	if (issues.length === 0) {
		await deps.notify({
			repo: pull.repo,
			prNumber: pull.number,
			stall: "conflict",
			runId,
			runUrl: pull.url,
		});
		return;
	}
	for (const issue of issues) {
		await deps.deliver(issue, {
			kind: "pull_request_stalled",
			deliveryId: `conflict:${pull.repo}#${pull.number}:${pull.headSha}`,
			repo: issue.repo,
			issueNumber: issue.issueNumber,
			prNumber: pull.number,
			stall: "conflict",
			runId,
			runUrl: pull.url,
		});
	}
}
