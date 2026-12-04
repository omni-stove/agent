import { dictionary } from "../i18n/locale";
import type { PullRequestStall } from "../types";
import type { ResumeAction } from "./github-asks";

/**
 * The words of the decision card, its button handler, `DecisionDesk`, `DecisionStore`, `answer_decision`, and
 * the decisions the agent itself asks (`ciGateDecision`, `noChangeDecision`, `stuckPullRequestDecision`), by the
 * thread's language. A worker's reason and options are shown as written and are not here; nor is what is
 * written to GitHub (`decisionComment`, `refixRequest`), which stays in Japanese.
 *
 * @example
 *   decisionWords(locale).cardTitle;
 */
export const decisionWords = dictionary({
	ja: {
		cardTitle: "判断が必要です",
		recommended: (label: string) => `${label}（推奨）`,
		delegate: "任せる",
		replyOtherIdea: "※ 別の案があればスレッドに返信してください",
		resend: "送り直す",
		decided: (chosen: string, by: string, delegated: boolean) =>
			delegated ? `${chosen}（${by}・agent に任せた）` : `${chosen}（${by}）`,
		resumeFailed: (action: ResumeAction): string => {
			const failed: Record<ResumeAction, string> = {
				relabel: "worker を再開できませんでした",
				unlabel: "worker のラベルを外せませんでした",
				close: "Issue を閉じられませんでした",
				refix: "自動修正をやり直させられませんでした",
			};
			return `決めたことを GitHub に書けなかったか、${failed[action]}。送り直してください`;
		},
		resuming: (action: ResumeAction): string => {
			const doing: Record<ResumeAction, string> = {
				relabel: "worker を再開しています",
				unlabel: "worker のラベルを外しています",
				close: "Issue を閉じています",
				refix: "自動修正をやり直させています",
			};
			return `決めたことを GitHub に書き、${doing[action]}`;
		},
		resumed: (input: {
			action: ResumeAction;
			target: string;
			issue: number;
			label: string;
		}): string => {
			const { target, issue, label } = input;
			switch (input.action) {
				case "relabel":
					return `決めたことを ${target} に書き、worker を再開しました`;
				case "unlabel":
					return `決めたことを ${target} に書き、Issue #${issue} から worker のラベル ${label} を外しました。手元で続けてください`;
				case "close":
					return `決めたことを ${target} に書き、Issue #${issue} を閉じました`;
				case "refix":
					return `決めたことを ${target} に書き、自動修正をやり直させました`;
			}
		},
		unregisteredPresser:
			"登録されていないため回答できません。スレッドで agent に GitHub のユーザー名を伝えて連携してください",
		notWaitingForResend: "この判断は送り直しを待っていません",
		alreadyDecided: "この判断はもう決まっています",
		unregisteredAnswerer: "この人は登録されていないため、回答を記録できません",
		alreadyDecidedAs: (recorded: string) =>
			`この判断はもう決まっています（${recorded}）`,
		optionWithDescription: (label: string, description: string) =>
			`${label}（${description}）`,
		recordedAndDone: (recorded: string, action: ResumeAction): string => {
			const done: Record<ResumeAction, string> = {
				relabel: "worker を再開しました",
				unlabel: "PR を手で引き取るので worker を止めました",
				close: "Issue を閉じました",
				refix: "PR の自動修正をもう一度動かしました",
			};
			return `「${recorded}」と記録し、${done[action]}`;
		},
		recordedButNotWritten: (recorded: string, reason: string) =>
			`「${recorded}」と記録しましたが、GitHub に書けませんでした: ${reason}`,
		workerNote: (message: string) => `worker の説明: ${message}`,
		noChangeWithoutLabel: (issue: number, url: string) =>
			`#${issue} は、worker が何も変更せずに終わったため PR がありません。worker を起動したラベルが分からないため、閉じるか指示し直すかを聞けません。Issue を確かめてください: ${url}`,
		stalledWithoutLabel: (pr: number, issue: number, url: string) =>
			`PR #${pr} を CI Gate が直せずに止めましたが、#${issue} で worker を起動したラベルが分からないため、やり直すか手元で引き取るかを聞けません。PR を確かめてください: ${url}`,
		autofixGaveUpWithoutLabel: (pr: number, issue: number, url: string) =>
			`PR #${pr} の自動修正が直りませんでしたが、#${issue} で worker を起動したラベルが分からないため、再試行するか手元で引き取るかを聞けません。PR を確かめてください: ${url}`,
		askNotAccepted: (input: {
			issue: number;
			run: string;
			error: string;
			url: string;
		}) =>
			`#${input.issue} の ${input.run} が求めた判断を受け取れませんでした: ${input.error}。run を確かめてください: ${input.url}`,
		decisionNotInThread: "この判断はこのスレッドにありません",
		unknownOption: (optionId: string, known: string) =>
			`この判断に選択肢 ${optionId} はありません（選択肢: ${known}）`,
		noRecommendation:
			"この判断には推奨案が無いため、任せられません。選択肢から選んでください",
		blankText: "自由入力の回答が空です",
		blankWorkerLabel: "worker を起動したラベルが空です",
		runIdNotNumeric: (runId: string) => `run ID ${runId} が数字ではありません`,
		blankReason: "判断を求める理由が空です",
		blankResumeLabel: "再開に使うラベルが空です",
		noOptions: "判断の選択肢がありません",
		optionWithoutId: "判断の選択肢に ID がありません",
		repeatedOptionId: (optionId: string) =>
			`判断の選択肢 ID ${optionId} が重複しています`,
		recommendationNotAnOption: (recommended: string) =>
			`判断の推奨案 ${recommended} が選択肢にありません`,
		ciGateReason: (pr: number) =>
			`PR #${pr} の自動修正を規定回数試しましたが、直りませんでした。どう進めますか？`,
		retry: {
			label: "再試行する",
			description:
				"worker のラベルを付け直して worker をもう一度動かし、PR を直させる",
		},
		takeOverAfterGiveUp: {
			label: "手元で引き取る",
			description:
				"worker のラベルを外し、以降は手元で PR を直す（worker は動かさない）",
		},
		noChangeReason: (issue: number) =>
			`#${issue} は、worker が何も変更せずに終わったため PR がありません。閉じますか？ 別のやり方で進めるなら、スレッドに指示を返信してください。`,
		closeIssue: {
			label: "Issue を閉じる",
			description: "やることが残っていないものとして Issue を閉じる",
		},
		stuckReason: (pr: number, stall: PullRequestStall) => {
			const why =
				stall === "conflict"
					? `PR #${pr} が base とコンフリクトし、自動では解消できませんでした。`
					: `PR #${pr} の自動修正を続けても、CI かレビューの指摘が直りませんでした。`;
			return `${why}どう進めますか？ 直し方の指示があれば、スレッドに返信してください。`;
		},
		refix: {
			label: "修正をやり直す",
			description:
				"自動修正をもう一度走らせ、コンフリクトの解消と CI・レビュー指摘の修正を試させる",
		},
		takeOverStuck: {
			label: "手元で引き取る",
			description:
				"worker のラベルを外し、以降は手元で PR を直す（push すると自動修正も再開する）",
		},
	},
	en: {
		cardTitle: "A decision is needed",
		recommended: (label: string) => `${label} (recommended)`,
		delegate: "Let the agent decide",
		replyOtherIdea: "Have another idea? Reply in this thread",
		resend: "Resend",
		decided: (chosen: string, by: string, delegated: boolean) =>
			delegated ? `${chosen} (${by}, left to the agent)` : `${chosen} (${by})`,
		resumeFailed: (action: ResumeAction): string => {
			const failed: Record<ResumeAction, string> = {
				relabel: "resume the worker",
				unlabel: "remove the worker's label",
				close: "close the issue",
				refix: "rerun the autofix",
			};
			return `Couldn't write the decision to GitHub or ${failed[action]}. Please resend it`;
		},
		resuming: (action: ResumeAction): string => {
			const doing: Record<ResumeAction, string> = {
				relabel: "resuming the worker",
				unlabel: "removing the worker's label",
				close: "closing the issue",
				refix: "rerunning the autofix",
			};
			return `Writing the decision to GitHub and ${doing[action]}`;
		},
		resumed: (input: {
			action: ResumeAction;
			target: string;
			issue: number;
			label: string;
		}): string => {
			const { target, issue, label } = input;
			switch (input.action) {
				case "relabel":
					return `Wrote the decision on ${target} and resumed the worker`;
				case "unlabel":
					return `Wrote the decision on ${target} and removed the worker label ${label} from Issue #${issue}. Please continue by hand`;
				case "close":
					return `Wrote the decision on ${target} and closed Issue #${issue}`;
				case "refix":
					return `Wrote the decision on ${target} and reran the autofix`;
			}
		},
		unregisteredPresser:
			"You can't answer because you aren't registered. Tell the agent your GitHub username in the thread to link it",
		notWaitingForResend: "This decision isn't waiting to be resent",
		alreadyDecided: "This decision has already been made",
		unregisteredAnswerer:
			"This person isn't registered, so their answer can't be recorded",
		alreadyDecidedAs: (recorded: string) =>
			`This decision has already been made (${recorded})`,
		optionWithDescription: (label: string, description: string) =>
			`${label} (${description})`,
		recordedAndDone: (recorded: string, action: ResumeAction): string => {
			const done: Record<ResumeAction, string> = {
				relabel: "resumed the worker",
				unlabel: "stopped the worker, as the PR is taken over by hand",
				close: "closed the issue",
				refix: "reran the PR's autofix",
			};
			return `Recorded "${recorded}" and ${done[action]}`;
		},
		recordedButNotWritten: (recorded: string, reason: string) =>
			`Recorded "${recorded}", but couldn't write it to GitHub: ${reason}`,
		workerNote: (message: string) => `The worker's explanation: ${message}`,
		noChangeWithoutLabel: (issue: number, url: string) =>
			`#${issue} has no PR because the worker finished without changing anything. The label that started the worker is unknown, so the agent can't ask whether to close the issue or give new instructions. Check the issue: ${url}`,
		stalledWithoutLabel: (pr: number, issue: number, url: string) =>
			`CI Gate stopped PR #${pr} without fixing it, but the label that started the worker on #${issue} is unknown, so the agent can't ask whether to redo the fix or take the PR over by hand. Check the PR: ${url}`,
		autofixGaveUpWithoutLabel: (pr: number, issue: number, url: string) =>
			`The autofix couldn't fix PR #${pr}, but the label that started the worker on #${issue} is unknown, so the agent can't ask whether to retry or take the PR over by hand. Check the PR: ${url}`,
		askNotAccepted: (input: {
			issue: number;
			run: string;
			error: string;
			url: string;
		}) =>
			`Couldn't take the decision that ${input.run} asked for on #${input.issue}: ${input.error}. Check the run: ${input.url}`,
		decisionNotInThread: "This decision isn't in this thread",
		unknownOption: (optionId: string, known: string) =>
			`This decision has no option ${optionId} (options: ${known})`,
		noRecommendation:
			"This decision has no recommended option, so it can't be left to the agent. Choose one of the options",
		blankText: "The free-form answer is empty",
		blankWorkerLabel: "The label that started the worker is blank",
		runIdNotNumeric: (runId: string) => `Run ID ${runId} isn't a number`,
		blankReason: "The reason for the decision is blank",
		blankResumeLabel: "The label to resume the worker with is blank",
		noOptions: "The decision has no options",
		optionWithoutId: "An option of the decision has no ID",
		repeatedOptionId: (optionId: string) =>
			`The decision uses option ID ${optionId} more than once`,
		recommendationNotAnOption: (recommended: string) =>
			`The decision's recommended option ${recommended} isn't one of its options`,
		ciGateReason: (pr: number) =>
			`The autofix tried PR #${pr} as many times as allowed but couldn't fix it. How do you want to proceed?`,
		retry: {
			label: "Retry",
			description:
				"Put the worker's label back on so the worker runs again and fixes the PR",
		},
		takeOverAfterGiveUp: {
			label: "Take it over",
			description:
				"Remove the worker's label and fix the PR by hand from now on (the worker won't run)",
		},
		noChangeReason: (issue: number) =>
			`#${issue} has no PR because the worker finished without changing anything. Close it? To go another way, reply in the thread with instructions.`,
		closeIssue: {
			label: "Close the issue",
			description: "Close the issue, as nothing is left to do",
		},
		stuckReason: (pr: number, stall: PullRequestStall) => {
			const why =
				stall === "conflict"
					? `PR #${pr} conflicts with its base, and the conflict couldn't be resolved automatically.`
					: `Further autofixes didn't fix CI or the review comments on PR #${pr}.`;
			return `${why} How do you want to proceed? If you have instructions on how to fix it, reply in the thread.`;
		},
		refix: {
			label: "Redo the fix",
			description:
				"Run the autofix again to resolve the conflicts and fix CI and the review comments",
		},
		takeOverStuck: {
			label: "Take it over",
			description:
				"Remove the worker's label and fix the PR by hand from now on (pushing restarts the autofix too)",
		},
	},
});
