import type { RepoName, RunWorkflow, WorkflowRunConclusion } from "../types";

/** The page of `repo`#`issue` on github.com. GitHub redirects it to the pull request when it is one. */
export function issueUrl(repo: string, issue: number): string {
	return `https://github.com/${repo}/issues/${issue}`;
}

/** The page of pull request `repo`#`pr` on github.com. */
export function pullUrl(repo: string, pr: number): string {
	return `https://github.com/${repo}/pull/${pr}`;
}

/** A workflow whose failure a thread tells. */
export type ProgressWorkflow = RunWorkflow | "ci-gate";

/**
 * Why a run stopped, as told to the thread.
 *
 * - `failure` / `cancelled` / `timed_out` / `startup_failure` / `action_required`: the run's conclusion on
 *   GitHub, or the result job's `job_result`.
 * - `ci_failed`: CI Gate returned `failed` (the review or CI did not pass).
 */
export type RunFailure =
	| "failure"
	| "cancelled"
	| "timed_out"
	| "startup_failure"
	| "action_required"
	| "ci_failed";

/**
 * Reads a completed run's conclusion as a failure to tell.
 *
 * @returns The failure, or `null` for a conclusion that tells nothing (`success`, `skipped`, `neutral`, `stale`).
 */
export function failureOf(
	conclusion: WorkflowRunConclusion,
): RunFailure | null {
	switch (conclusion) {
		case "failure":
		case "cancelled":
		case "timed_out":
		case "startup_failure":
		case "action_required":
			return conclusion;
		case "success":
		case "skipped":
		case "neutral":
		case "stale":
			return null;
	}
}

function issueLink(repo: RepoName, issue: number): string {
	return `[#${issue}](${issueUrl(repo, issue)})`;
}

function pullLink(repo: RepoName, pr: number): string {
	return `[#${pr}](${pullUrl(repo, pr)})`;
}

/** The message that issue-worker opened (or updated) pull request `pr` for `repo`#`issue`. */
export function pullRequestMessage(
	repo: RepoName,
	issue: number,
	pr: number,
): string {
	return `${issueLink(repo, issue)} の PR を作りました: ${pullLink(repo, pr)}`;
}

/** The message that pull request `pr` of `repo`#`issue` was merged. */
export function mergedMessage(
	repo: RepoName,
	issue: number,
	pr: number,
): string {
	return `${issueLink(repo, issue)} の PR ${pullLink(repo, pr)} を merge しました。`;
}

/** The message that `repo`#`issue` can now be worked on (the issue it waited for closed). */
export function readyMessage(repo: RepoName, issue: number): string {
	return `${issueLink(repo, issue)} に着手できるようになりました。`;
}

/**
 * The message that a run for `repo`#`issue` stopped: which workflow, why, the PR when known, and the run's link
 * to find the failed step from.
 */
export function failedMessage(input: {
	repo: RepoName;
	issue: number;
	workflow: ProgressWorkflow;
	failure: RunFailure;
	pr?: number;
	runUrl: string;
}): string {
	const { repo, pr } = input;
	return [
		`${issueLink(repo, input.issue)} の${workflowName(input.workflow)}が止まりました。`,
		`理由: ${failureReason(input.failure)}`,
		...(pr === undefined ? [] : [`PR: ${pullLink(repo, pr)}`]),
		`[実行の記録](${input.runUrl})`,
	].join("\n");
}

/**
 * The message that `workflow` has not started on `repo`#`issue` `minutes` minutes after the agent labelled it,
 * with what to check.
 */
export function notStartedMessage(input: {
	repo: RepoName;
	issue: number;
	workflow: RunWorkflow;
	minutes: number;
}): string {
	return [
		`${issueLink(input.repo, input.issue)} にラベルを付けてから${input.minutes}分たちましたが、${workflowName(input.workflow)}の workflow が起動していません。`,
		"repo の Actions が有効か、ラベルで起動する workflow が置かれているかを確かめてください。ラベルを付け直すと、もう一度待ちます。",
	].join("\n");
}

/**
 * The message that the run `runUrl` of `workflow` on `repo`#`issue` is no longer found on GitHub (deleted, or the
 * App lost access to the repo), so the agent stopped waiting for it.
 */
export function runMissingMessage(input: {
	repo: RepoName;
	issue: number;
	workflow: RunWorkflow;
	runUrl: string;
}): string {
	return [
		`${issueLink(input.repo, input.issue)} の${workflowName(input.workflow)}の run が GitHub で見つからないため、終わったものとして扱います。`,
		`[実行の記録](${input.runUrl})`,
	].join("\n");
}

/** The message that manual issue `manual` was closed on GitHub, so the agent closed parent issue `parent`. */
export function parentClosedMessage(
	repo: RepoName,
	manual: number,
	parent: number,
): string {
	return `manual Issue ${issueLink(repo, manual)} が GitHub で閉じられたので、親 Issue ${issueLink(repo, parent)} を閉じました。`;
}

function failureReason(failure: RunFailure): string {
	switch (failure) {
		case "failure":
			return "run が失敗で終わりました。実行の記録で失敗した step を確かめてください";
		case "cancelled":
			return "run が取り消されました";
		case "timed_out":
			return "run が時間切れで止まりました";
		case "startup_failure":
			return "run を始められませんでした。workflow の設定を確かめてください";
		case "action_required":
			return "run を動かすには承認が要ります。実行の記録から承認してください";
		case "ci_failed":
			return "レビューか CI が通りませんでした。PR を確かめてください";
	}
}

function workflowName(workflow: ProgressWorkflow): string {
	switch (workflow) {
		case "planner":
			return "計画（planner）";
		case "issue-worker":
			return "実装（issue-worker）";
		case "ci-gate":
			return " CI Gate ";
	}
}
