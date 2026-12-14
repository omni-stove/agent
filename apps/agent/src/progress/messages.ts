import { dictionary, type Locale } from "../i18n/locale";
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
	planner: "計画",
	"issue-worker": "実装",
	"ci-gate": " CI Gate ",
};

const EN_WORKFLOWS: Record<ProgressWorkflow, string> = {
	planner: "planning",
	"issue-worker": "implementation",
	"ci-gate": "CI Gate",
};

/**
 * The words a thread's progress is told in: the messages below, the handover card (`handoverCard`), what pressing
 * its button tells (`handleHandoverAction`) and the reasons `ProgressDesk` returns. Issues and pull requests are
 * passed in as Markdown links or `#123 <url>`, and a mention `to` as `<mention> ` or `""`.
 *
 * @example
 *   progressWords(locale).merged("[#12](https://github.com/acme/app/issues/12)", "[#20](https://github.com/acme/app/pull/20)");
 */
export const progressWords = dictionary({
	ja: {
		pullRequest: (issue: string, pr: string) => `${issue} の PR を作成: ${pr}`,
		merged: (issue: string, pr: string) => `${issue} の PR ${pr} を merge`,
		failed: (issue: string, workflow: ProgressWorkflow, reason: string) =>
			`${issue} の${JA_WORKFLOWS[workflow]}が停止（${reason}）`,
		runLog: "実行の記録",
		notStarted: (issue: string, workflow: RunWorkflow, minutes: number) =>
			`${issue} の${JA_WORKFLOWS[workflow]}（${workflow}）が${minutes}分たっても起動しない。Actions の有効化と workflow の配置を確認（ラベルを付け直すと再度待つ）`,
		parentClosed: (manual: string, parent: string) =>
			`manual Issue ${manual} が閉じたので親 Issue ${parent} も閉じた`,
		failures: {
			failure: "step が失敗",
			cancelled: "run が取り消された",
			timed_out: "時間切れ",
			startup_failure: "run を開始できず。workflow の設定を確認",
			action_required: "承認待ち。実行の記録から承認",
			ci_failed: "レビューか CI が不合格",
		} satisfies Record<RunFailure, string>,
		completeButton: "完了にする",
		parentClosedDone: (to: string, parent: string) =>
			`✅ ${to}親 Issue ${parent} が閉じ、依頼完了`,
		completedParent: (by: string, parent: string) =>
			`✅ ${parent} を閉じた（${by}）`,
		completedManualAndParent: (by: string, manual: string, parent: string) =>
			`✅ ${manual} と ${parent} を閉じた（${by}）`,
		childrenClosed: (to: string, parent: string) =>
			`✅ ${to}子 Issue がすべて完了。「完了にする」で親 Issue ${parent} を閉じる`,
		childrenClosedButManual: (to: string, manual: string) =>
			`${to}manual 以外の子 Issue がすべて完了。残りの手作業: ${manual}\n終わったら「完了にする」`,
		closingIssues: "Issue を閉じている…",
		unregistered:
			"登録されていないため完了にできません。スレッドで agent に GitHub のユーザー名を伝えて連携してください",
		beingCompleted: "ほかの人が完了にしているところです",
		alreadyCompleted: "この依頼はもう完了しています",
		pressAgain: (reason: string) =>
			`${reason}。もう一度「完了にする」を押してください`,
		childrenUnreadable: (reason: string) =>
			`子 Issue がすべて閉じたかを確かめられませんでした: ${reason}`,
		parentUnclosed: (reason: string) =>
			`手作業の Issue が閉じたが、親 Issue を閉じられなかった: ${reason}`,
		noSuchHandover: "この完了の受け渡しはこのスレッドにありません",
	},
	en: {
		pullRequest: (issue: string, pr: string) =>
			`Opened a pull request for ${issue}: ${pr}`,
		merged: (issue: string, pr: string) =>
			`Merged pull request ${pr} for ${issue}`,
		failed: (issue: string, workflow: ProgressWorkflow, reason: string) =>
			`The ${EN_WORKFLOWS[workflow]} of ${issue} stopped (${reason})`,
		runLog: "Run log",
		notStarted: (issue: string, workflow: RunWorkflow, minutes: number) =>
			`The ${EN_WORKFLOWS[workflow]} (${workflow}) for ${issue} has not started ${minutes === 1 ? "a minute" : `${minutes} minutes`} after the label. Check that Actions is enabled and the workflow is in the repo (labeling again waits once more)`,
		parentClosed: (manual: string, parent: string) =>
			`Manual issue ${manual} closed, so parent issue ${parent} was closed too`,
		failures: {
			failure: "a step failed",
			cancelled: "the run was cancelled",
			timed_out: "timed out",
			startup_failure: "the run could not start; check the workflow's settings",
			action_required: "awaiting approval; approve it from the run log",
			ci_failed: "the review or CI did not pass",
		},
		completeButton: "Mark as done",
		parentClosedDone: (to: string, parent: string) =>
			`✅ ${to}Parent issue ${parent} closed; request done`,
		completedParent: (by: string, parent: string) =>
			`✅ Closed ${parent} (${by})`,
		completedManualAndParent: (by: string, manual: string, parent: string) =>
			`✅ Closed ${manual} and ${parent} (${by})`,
		childrenClosed: (to: string, parent: string) =>
			`✅ ${to}All child issues done. "Mark as done" closes parent issue ${parent}`,
		childrenClosedButManual: (to: string, manual: string) =>
			`${to}All child issues but the manual one done. Manual work left: ${manual}\nThen press "Mark as done"`,
		closingIssues: "Closing the issues…",
		unregistered:
			"You are not registered, so you cannot mark this as done. Tell the agent your GitHub username in the thread to link it",
		beingCompleted: "Someone else is marking this as done",
		alreadyCompleted: "This request is already done",
		pressAgain: (reason: string) => `${reason}. Press "Mark as done" again`,
		childrenUnreadable: (reason: string) =>
			`Could not check whether all child issues are closed: ${reason}`,
		parentUnclosed: (reason: string) =>
			`The manual issue closed, but the parent issue could not be closed: ${reason}`,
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
		words.failed(
			issueLink(repo, input.issue),
			input.workflow,
			words.failures[input.failure],
		),
		[
			...(pr === undefined ? [] : [`PR ${pullLink(repo, pr)}`]),
			`[${words.runLog}](${input.runUrl})`,
		].join(" · "),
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
	locale: Locale,
): string {
	return progressWords(locale).notStarted(
		issueLink(input.repo, input.issue),
		input.workflow,
		input.minutes,
	);
}

/**
 * The message that manual issue `manual` was closed on GitHub, so the agent closed parent issue `parent`, in the
 * thread's `locale`.
 */
export function parentClosedMessage(
	repo: RepoName,
	manual: number,
	parent: number,
	locale: Locale,
): string {
	return progressWords(locale).parentClosed(
		issueLink(repo, manual),
		issueLink(repo, parent),
	);
}
