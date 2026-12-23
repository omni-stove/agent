import { dictionary } from "../i18n/locale";
import type { PullRequestStall } from "../types";
import type { ResumeAction } from "./github-asks";

/**
 * The words of the decision card, its button handler, `DecisionDesk`, `DecisionStore`, `request`'s `answer`, and
 * the decisions the agent itself asks (`ciGateDecision`, `noChangeDecision`, `stuckPullRequestDecision`), by the
 * thread's language. A worker's reason and options are shown as written and are not here; nor is what is
 * written to GitHub (`decisionComment`, `refixRequest`), which stays in Japanese.
 *
 * @example
 *   decisionWords(locale).delegate;
 */
export const decisionWords = dictionary({
	ja: {
		recommended: (label: string) => `${label}（推奨）`,
		delegate: "任せる",
		replyOtherIdea: "※ 別案はスレッドに返信",
		resend: "送り直す",
		decided: (chosen: string, by: string, delegated: boolean) =>
			delegated ? `${chosen}（${by}・agent に任せた）` : `${chosen}（${by}）`,
		resumeFailed: (action: ResumeAction): string => {
			const failed: Record<ResumeAction, string> = {
				relabel: "worker を再開できなかった",
				unlabel: "worker のラベルを外せなかった",
				close: "Issue を閉じられなかった",
				refix: "自動修正をやり直させられなかった",
			};
			return `決めたことを GitHub に書けなかったか、${failed[action]}。送り直して`;
		},
		resuming: (action: ResumeAction): string => {
			const doing: Record<ResumeAction, string> = {
				relabel: "worker を再開中…",
				unlabel: "worker のラベルを外し中…",
				close: "Issue を閉じ中…",
				refix: "自動修正をやり直し中…",
			};
			return doing[action];
		},
		resendIfStuck: "10 分たっても終わらなければ送り直して",
		resumed: (input: {
			action: ResumeAction;
			issue: number;
			label: string;
		}): string => {
			const { issue, label } = input;
			switch (input.action) {
				case "relabel":
					return "worker を再開";
				case "unlabel":
					return `Issue #${issue} から worker のラベル ${label} を外した。続きは手元で`;
				case "close":
					return `Issue #${issue} を閉じた`;
				case "refix":
					return "自動修正をやり直し";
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
				relabel: "worker を再開",
				unlabel: "PR を手で引き取るので worker を停止",
				close: "Issue を閉じた",
				refix: "PR の自動修正を再実行",
			};
			return `「${recorded}」と記録し、${done[action]}`;
		},
		recordedButNotWritten: (recorded: string, reason: string) =>
			`「${recorded}」と記録しましたが、GitHub に書けませんでした: ${reason}`,
		workerNote: (message: string) => `worker の説明: ${message}`,
		noChangeWithoutLabel: (issue: number, url: string) =>
			`#${issue} は worker が何も変更せず終了（PR なし）: ${url}`,
		stalledWithoutLabel: (pr: number, url: string) =>
			`PR #${pr} は CI Gate が直せず停止: ${url}`,
		autofixGaveUpWithoutLabel: (pr: number, url: string) =>
			`PR #${pr} は自動修正で直らず: ${url}`,
		askNotAccepted: (input: {
			issue: number;
			run: string;
			error: string;
			url: string;
		}) =>
			`#${input.issue} の ${input.run} が求めた判断を受け取れず（${input.error}）: ${input.url}`,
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
		ciGateReason: "自動修正を規定回数試しても直らない",
		retry: {
			label: "再試行する",
			description: "worker のラベルを付け直し、worker に PR を直させる",
		},
		takeOverAfterGiveUp: {
			label: "手元で引き取る",
			description: "worker のラベルを外し、手元で直す",
		},
		noChangeReason: "worker が何も変更せず終了し、PR が無い。閉じる？",
		closeIssue: {
			label: "Issue を閉じる",
			description: "やることは残っていないとして閉じる",
		},
		stuckReason: (stall: PullRequestStall): string =>
			stall === "conflict"
				? "base とコンフリクトしていて、このままではマージできない"
				: "自動修正を続けても CI かレビューの指摘が直らない",
		refix: {
			label: "修正をやり直す",
			description: "自動修正をもう一度走らせる",
		},
		takeOverStuck: {
			label: "手元で引き取る",
			description: "worker のラベルを外し、手元で直す（push で自動修正も再開）",
		},
	},
	en: {
		recommended: (label: string) => `${label} (recommended)`,
		delegate: "Let the agent decide",
		replyOtherIdea: "Other ideas: reply in the thread",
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
			return `Couldn't write the decision to GitHub or ${failed[action]}. Resend it`;
		},
		resuming: (action: ResumeAction): string => {
			const doing: Record<ResumeAction, string> = {
				relabel: "Resuming the worker",
				unlabel: "Removing the worker's label",
				close: "Closing the issue",
				refix: "Rerunning the autofix",
			};
			return doing[action];
		},
		resendIfStuck: "If it hasn't finished in 10 minutes, resend it",
		resumed: (input: {
			action: ResumeAction;
			issue: number;
			label: string;
		}): string => {
			const { issue, label } = input;
			switch (input.action) {
				case "relabel":
					return "Resumed the worker";
				case "unlabel":
					return `Removed the worker label ${label} from Issue #${issue}. Continue by hand`;
				case "close":
					return `Closed Issue #${issue}`;
				case "refix":
					return "Reran the autofix";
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
			`#${issue}: the worker changed nothing (no PR): ${url}`,
		stalledWithoutLabel: (pr: number, url: string) =>
			`CI Gate stopped PR #${pr} unfixed: ${url}`,
		autofixGaveUpWithoutLabel: (pr: number, url: string) =>
			`The autofix couldn't fix PR #${pr}: ${url}`,
		askNotAccepted: (input: {
			issue: number;
			run: string;
			error: string;
			url: string;
		}) =>
			`Couldn't take the decision ${input.run} asked for on #${input.issue} (${input.error}): ${input.url}`,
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
		ciGateReason: "The autofix ran as often as allowed and couldn't fix it",
		retry: {
			label: "Retry",
			description: "Put the worker's label back so the worker fixes the PR",
		},
		takeOverAfterGiveUp: {
			label: "Take it over",
			description: "Remove the worker's label and fix it by hand",
		},
		noChangeReason: "The worker changed nothing, so there is no PR. Close it?",
		closeIssue: {
			label: "Close the issue",
			description: "Nothing is left to do",
		},
		stuckReason: (stall: PullRequestStall): string =>
			stall === "conflict"
				? "Conflicts with its base and can't be merged as it is"
				: "Further autofixes didn't fix CI or the review comments",
		refix: {
			label: "Redo the fix",
			description: "Run the autofix again",
		},
		takeOverStuck: {
			label: "Take it over",
			description:
				"Remove the worker's label and fix it by hand (pushing restarts the autofix too)",
		},
	},
});
