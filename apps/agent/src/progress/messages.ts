import type { AgentNotify } from "../notify/types";
import type { NotifyWorkflow } from "../types";

/** The page of `repo`#`issue` on github.com. GitHub redirects it to the pull request when it is one. */
export function issueUrl(repo: string, issue: number): string {
	return `https://github.com/${repo}/issues/${issue}`;
}

/** The page of pull request `repo`#`pr` on github.com. */
export function pullUrl(repo: string, pr: number): string {
	return `https://github.com/${repo}/pull/${pr}`;
}

/**
 * Builds the short Markdown message a thread posts for a notification about one of its issues.
 *
 * - `run_started`: nothing (the run ledger records it).
 * - `run_finished`, `success`: the PR's link — opened by issue-worker, or passed by CI Gate. Nothing when the
 *   notification names no PR (the planner's result arrives through its own webhook).
 * - `run_finished`, `merged`: that the PR was merged.
 * - `run_finished`, `failure` / `cancelled`: what failed, why, and the run's link.
 * - `issues_unblocked`: that the issue can now be worked on.
 *
 * A `run_finished` carrying `needs_decision` gets nothing here, because the decision's card says it. So does one
 * from `unblock`, whose result arrives as `issues_unblocked`, and one without a `conclusion`.
 *
 * @returns The message, or `null` when nothing is to be posted.
 */
export function progressMessage(notification: AgentNotify): string | null {
	const issue = `[#${notification.issue}](${issueUrl(notification.repo, notification.issue)})`;
	switch (notification.event) {
		case "run_started":
			return null;
		case "issues_unblocked":
			return `${issue} に着手できるようになりました。`;
		case "run_finished":
			return finishedMessage(notification, issue);
	}
}

function finishedMessage(
	notification: AgentNotify,
	issue: string,
): string | null {
	if (
		notification.needs_decision !== undefined ||
		notification.workflow === "unblock"
	) {
		return null;
	}
	const pr =
		notification.pr === undefined
			? null
			: `[#${notification.pr}](${pullUrl(notification.repo, notification.pr)})`;
	switch (notification.conclusion) {
		case undefined:
			return null;
		case "merged":
			return pr === null
				? `${issue} の PR を merge しました。`
				: `${issue} の PR ${pr} を merge しました。`;
		case "success":
			if (pr === null) {
				return null;
			}
			return notification.workflow === "ci-gate"
				? `${issue} の PR ${pr} が CI Gate を通りました。`
				: `${issue} の PR を作りました: ${pr}`;
		case "failure":
		case "cancelled":
			return [
				`${issue} の${workflowName(notification.workflow)}が止まりました。`,
				`理由: ${
					notification.conclusion === "failure"
						? "run が失敗で終わりました。実行の記録で失敗した step を確かめてください"
						: "run が取り消されました"
				}`,
				...(pr === null ? [] : [`PR: ${pr}`]),
				`実行の記録: ${notification.run_url}`,
			].join("\n");
	}
}

function workflowName(workflow: NotifyWorkflow): string {
	switch (workflow) {
		case "planner":
			return "計画（planner）";
		case "issue-worker":
			return "実装（issue-worker）";
		case "ci-gate":
			return " CI Gate ";
		case "unblock":
			return "unblock";
	}
}
