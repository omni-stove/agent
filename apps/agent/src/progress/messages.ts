import { DEFAULT_LOCALE, dictionary, type Locale } from "../i18n/locale";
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

const JA_WORKFLOWS: Record<ProgressWorkflow, string> = {
	planner: "計画（planner）",
	"issue-worker": "実装（issue-worker）",
	"ci-gate": " CI Gate ",
};

const EN_WORKFLOWS: Record<ProgressWorkflow, string> = {
	planner: "planning (planner)",
	"issue-worker": "implementation (issue-worker)",
	"ci-gate": "CI Gate",
};

/**
 * The words a thread's progress is told in: the messages below, the handover card (`handoverCard`), what pressing
 * its button tells (`handleHandoverAction`) and the reasons `ProgressDesk` returns. Issues and pull requests are
 * passed in as Markdown links or `#123 <url>`, and a mention `to` as `<mention> ` or `""`.
 *
 * @example
 *   progressWords(locale).ready("[#12](https://github.com/acme/app/issues/12)");
 */
export const progressWords = dictionary({
	ja: {
		pullRequest: (issue: string, pr: string) =>
			`${issue} の PR を作りました: ${pr}`,
		merged: (issue: string, pr: string) =>
			`${issue} の PR ${pr} を merge しました。`,
		ready: (issue: string) => `${issue} に着手できるようになりました。`,
		failed: (issue: string, workflow: ProgressWorkflow) =>
			`${issue} の${JA_WORKFLOWS[workflow]}が止まりました。`,
		reason: (reason: string) => `理由: ${reason}`,
		runLog: "実行の記録",
		notStarted: (issue: string, workflow: RunWorkflow, minutes: number) =>
			`${issue} にラベルを付けてから${minutes}分たちましたが、${JA_WORKFLOWS[workflow]}の workflow が起動していません。`,
		notStartedHint:
			"repo の Actions が有効か、ラベルで起動する workflow が置かれているかを確かめてください。ラベルを付け直すと、もう一度待ちます。",
		runMissing: (issue: string, workflow: RunWorkflow) =>
			`${issue} の${JA_WORKFLOWS[workflow]}の run が GitHub で見つからないため、終わったものとして扱います。`,
		parentClosed: (manual: string, parent: string) =>
			`manual Issue ${manual} が GitHub で閉じられたので、親 Issue ${parent} を閉じました。`,
		failures: {
			failure:
				"run が失敗で終わりました。実行の記録で失敗した step を確かめてください",
			cancelled: "run が取り消されました",
			timed_out: "run が時間切れで止まりました",
			startup_failure:
				"run を始められませんでした。workflow の設定を確かめてください",
			action_required:
				"run を動かすには承認が要ります。実行の記録から承認してください",
			ci_failed: "レビューか CI が通りませんでした。PR を確かめてください",
		} satisfies Record<RunFailure, string>,
		completeButton: "完了にする",
		completedTitle: "依頼が完了しました",
		parentClosedDone: (to: string, parent: string) =>
			`✅ ${to}親 Issue ${parent} が閉じ、この依頼は完了しました`,
		completedParent: (by: string, parent: string) =>
			`✅ 完了にしました（${by}）。親 Issue ${parent} を閉じました`,
		completedManualAndParent: (by: string, manual: string, parent: string) =>
			`✅ 完了にしました（${by}）。manual Issue ${manual} と親 Issue ${parent} を閉じました`,
		implementedTitle: "実装が終わりました",
		childrenClosed: (to: string, parent: string) =>
			`${to}子 Issue がすべて閉じました。「完了にする」を押すと親 Issue ${parent} を閉じます`,
		childrenClosedButManual: (to: string, manual: string, parent: string) =>
			`${to}manual 以外の子 Issue がすべて閉じました。残りはあなたの作業です: ${manual}\n終わったら「完了にする」を押してください。manual Issue と親 Issue ${parent} を閉じます`,
		closingIssues: "Issue を閉じています…",
		unregistered:
			"登録されていないため完了にできません。登録済みの人に、agent への登録を頼んでください",
		beingCompleted: "ほかの人が完了にしているところです",
		alreadyCompleted: "この依頼はもう完了しています",
		pressAgain: (reason: string) =>
			`${reason}。もう一度「完了にする」を押してください`,
		childrenUnreadable: (reason: string) =>
			`子 Issue がすべて閉じたかを確かめられませんでした: ${reason}`,
		noSuchHandover: "この完了の受け渡しはこのスレッドにありません",
	},
	en: {
		pullRequest: (issue: string, pr: string) =>
			`Opened a pull request for ${issue}: ${pr}`,
		merged: (issue: string, pr: string) =>
			`Merged pull request ${pr} for ${issue}.`,
		ready: (issue: string) => `${issue} can now be worked on.`,
		failed: (issue: string, workflow: ProgressWorkflow) =>
			`The ${EN_WORKFLOWS[workflow]} run for ${issue} stopped.`,
		reason: (reason: string) => `Reason: ${reason}`,
		runLog: "Run log",
		notStarted: (issue: string, workflow: RunWorkflow, minutes: number) =>
			`${minutes === 1 ? "A minute has" : `${minutes} minutes have`} passed since ${issue} was labeled, but the ${EN_WORKFLOWS[workflow]} workflow has not started.`,
		notStartedHint:
			"Check that Actions is enabled for the repo and that the repo has the workflow the label starts. Labeling the issue again waits for it once more.",
		runMissing: (issue: string, workflow: RunWorkflow) =>
			`The ${EN_WORKFLOWS[workflow]} run for ${issue} is no longer found on GitHub, so it is treated as finished.`,
		parentClosed: (manual: string, parent: string) =>
			`Manual issue ${manual} was closed on GitHub, so parent issue ${parent} was closed.`,
		failures: {
			failure: "The run failed. Check the failed step in the run log",
			cancelled: "The run was cancelled",
			timed_out: "The run timed out",
			startup_failure: "The run could not start. Check the workflow's settings",
			action_required:
				"The run needs approval to go on. Approve it from the run log",
			ci_failed: "The review or CI did not pass. Check the pull request",
		},
		completeButton: "Mark as done",
		completedTitle: "Request done",
		parentClosedDone: (to: string, parent: string) =>
			`✅ ${to}Parent issue ${parent} closed, so this request is done`,
		completedParent: (by: string, parent: string) =>
			`✅ Marked as done (${by}). Closed parent issue ${parent}`,
		completedManualAndParent: (by: string, manual: string, parent: string) =>
			`✅ Marked as done (${by}). Closed manual issue ${manual} and parent issue ${parent}`,
		implementedTitle: "Implementation finished",
		childrenClosed: (to: string, parent: string) =>
			`${to}All child issues are closed. Press "Mark as done" to close parent issue ${parent}`,
		childrenClosedButManual: (to: string, manual: string, parent: string) =>
			`${to}All child issues but the manual one are closed. The rest is your work: ${manual}\nWhen you are done, press "Mark as done" to close the manual issue and parent issue ${parent}`,
		closingIssues: "Closing the issues…",
		unregistered:
			"You are not registered, so you cannot mark this as done. Ask someone registered to register you with the agent",
		beingCompleted: "Someone else is marking this as done",
		alreadyCompleted: "This request is already done",
		pressAgain: (reason: string) => `${reason}. Press "Mark as done" again`,
		childrenUnreadable: (reason: string) =>
			`Could not check whether all child issues are closed: ${reason}`,
		noSuchHandover: "This handover is not in this thread",
	},
});

function issueLink(repo: RepoName, issue: number): string {
	return `[#${issue}](${issueUrl(repo, issue)})`;
}

function pullLink(repo: RepoName, pr: number): string {
	return `[#${pr}](${pullUrl(repo, pr)})`;
}

/**
 * The message that issue-worker opened (or updated) pull request `pr` for `repo`#`issue`, in the thread's
 * `locale`.
 */
export function pullRequestMessage(
	repo: RepoName,
	issue: number,
	pr: number,
	locale: Locale,
): string {
	return progressWords(locale).pullRequest(
		issueLink(repo, issue),
		pullLink(repo, pr),
	);
}

/** The message that pull request `pr` of `repo`#`issue` was merged, in the thread's `locale`. */
export function mergedMessage(
	repo: RepoName,
	issue: number,
	pr: number,
	locale: Locale,
): string {
	return progressWords(locale).merged(
		issueLink(repo, issue),
		pullLink(repo, pr),
	);
}

/**
 * The message that `repo`#`issue` can now be worked on (the issue it waited for closed), in the thread's
 * `locale`.
 */
export function readyMessage(
	repo: RepoName,
	issue: number,
	locale: Locale,
): string {
	return progressWords(locale).ready(issueLink(repo, issue));
}

/**
 * The message that a run for `repo`#`issue` stopped: which workflow, why, the PR when known, and the run's link
 * to find the failed step from, in the thread's `locale`.
 */
export function failedMessage(
	input: {
		repo: RepoName;
		issue: number;
		workflow: ProgressWorkflow;
		failure: RunFailure;
		pr?: number;
		runUrl: string;
	},
	locale: Locale,
): string {
	const { repo, pr } = input;
	const words = progressWords(locale);
	return [
		words.failed(issueLink(repo, input.issue), input.workflow),
		words.reason(words.failures[input.failure]),
		...(pr === undefined ? [] : [`PR: ${pullLink(repo, pr)}`]),
		`[${words.runLog}](${input.runUrl})`,
	].join("\n");
}

/**
 * The message that `workflow` has not started on `repo`#`issue` `minutes` minutes after the agent labelled it,
 * with what to check, in the thread's `locale`.
 */
export function notStartedMessage(
	input: {
		repo: RepoName;
		issue: number;
		workflow: RunWorkflow;
		minutes: number;
	},
	// Optional because its caller, runs/reconcile.ts, is outside this module and does not pass one yet.
	locale: Locale = DEFAULT_LOCALE,
): string {
	const words = progressWords(locale);
	return [
		words.notStarted(
			issueLink(input.repo, input.issue),
			input.workflow,
			input.minutes,
		),
		words.notStartedHint,
	].join("\n");
}

/**
 * The message that the run `runUrl` of `workflow` on `repo`#`issue` is no longer found on GitHub (deleted, or the
 * App lost access to the repo), so the agent stopped waiting for it, in the thread's `locale`.
 */
export function runMissingMessage(
	input: {
		repo: RepoName;
		issue: number;
		workflow: RunWorkflow;
		runUrl: string;
	},
	// Optional because its caller, runs/reconcile.ts, is outside this module and does not pass one yet.
	locale: Locale = DEFAULT_LOCALE,
): string {
	const words = progressWords(locale);
	return [
		words.runMissing(issueLink(input.repo, input.issue), input.workflow),
		`[${words.runLog}](${input.runUrl})`,
	].join("\n");
}

/**
 * The message that manual issue `manual` was closed on GitHub, so the agent closed parent issue `parent`, in the
 * thread's `locale`.
 */
export function parentClosedMessage(
	repo: RepoName,
	manual: number,
	parent: number,
	// Optional because its caller, runs/reconcile.ts, is outside this module and does not pass one yet.
	locale: Locale = DEFAULT_LOCALE,
): string {
	return progressWords(locale).parentClosed(
		issueLink(repo, manual),
		issueLink(repo, parent),
	);
}
