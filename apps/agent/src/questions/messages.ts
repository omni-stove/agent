import { dictionary } from "../i18n/locale";
import type { RequestStatus } from "../types";

/**
 * The words of the question card, its button handler, `QuestionDesk`, `ThreadStore` and `answer_question`, by
 * the thread's language. The planner's questions and options are shown as written and are not here.
 *
 * @example
 *   questionWords(locale).cardTitle;
 */
export const questionWords = dictionary({
	ja: {
		cardTitle: "未決の点",
		recommended: (label: string) => `${label}（推奨）`,
		delegate: "任せる",
		delegateRest: "残りは全部任せる",
		replyOtherIdea: "※ 別案はスレッドに返信",
		answersNotPosted: "回答はそろったが、親 Issue に書けなかった。送り直して",
		resend: "送り直す",
		closedNote: (status: RequestStatus): string => {
			switch (status) {
				case "cancelled":
					return "依頼は取り消し済み";
				case "filed":
					return "回答をもとに起票済み";
				case "held":
					return "依頼は起票だけにして、計画を止めている";
				default:
					return "回答を親 Issue に書き、計画し直し中…";
			}
		},
		answered: (chosen: string, by: string, delegated: boolean) =>
			delegated ? `${chosen}（${by}・agent に任せた）` : `${chosen}（${by}）`,
		unregisteredPresser:
			"登録されていないため回答できません。スレッドで agent に GitHub のユーザー名を伝えて連携してください",
		noLongerAccepting: "この依頼はもう回答を受け付けていません",
		noQuestionsInResult: "planner の結果に未決の点がありません",
		noWaitingQuestion: "このスレッドに回答を待っている質問はありません",
		requestNotInThread: "この依頼はこのスレッドにありません",
		questionNotInRequest: (questionId: string) =>
			`質問 ${questionId} はこの依頼にありません。計画し直しで無くなった可能性があります`,
		unknownOption: (questionId: string, optionId: string, known: string) =>
			`質問 ${questionId} に選択肢 ${optionId} はありません（選択肢: ${known}）`,
		blankText: "自由入力の回答が空です",
		questionWithoutId: "planner の質問に ID がありません",
		repeatedQuestionId: (questionId: string) =>
			`planner の質問 ID ${questionId} が重複しています`,
		questionWithoutOptions: (questionId: string) =>
			`planner の質問 ${questionId} に選択肢がありません`,
		repeatedOptionIds: (questionId: string) =>
			`planner の質問 ${questionId} の選択肢 ID が重複しています`,
		recommendationNotAnOption: (questionId: string, recommended: string) =>
			`planner の質問 ${questionId} の推奨案 ${recommended} が選択肢にありません`,
		unregisteredAnswerer: "この人は登録されていないため、回答を記録できません",
		closedForTool:
			"この依頼はもう回答を受け付けていません（計画し直し中か、起票済み・取り消し済み）",
		optionWithDescription: (label: string, description: string) =>
			`${label}（${description}）`,
		recordedButNotPosted: (recorded: string, error: string) =>
			`「${recorded}」と記録しましたが、回答を親 Issue に書けませんでした: ${error}`,
		recordedAndReplanning: (recorded: string) =>
			`「${recorded}」と記録しました。回答がそろったので計画し直します`,
		recorded: (recorded: string, remaining: number) =>
			remaining > 0
				? `「${recorded}」と記録しました（残りの質問 ${remaining} 件）`
				: `「${recorded}」と記録しました`,
	},
	en: {
		cardTitle: "Open points",
		recommended: (label: string) => `${label} (recommended)`,
		delegate: "Let the agent decide",
		delegateRest: "Let the agent decide the rest",
		replyOtherIdea: "Other ideas: reply in the thread",
		answersNotPosted:
			"All answered, but the answers couldn't be posted to the parent issue. Resend them",
		resend: "Resend",
		closedNote: (status: RequestStatus): string => {
			switch (status) {
				case "cancelled":
					return "This request was cancelled";
				case "filed":
					return "Filed the issues based on the answers";
				case "held":
					return "This request is filed only, and planning is stopped";
				default:
					return "Posted the answers to the parent issue and re-planning";
			}
		},
		answered: (chosen: string, by: string, delegated: boolean) =>
			delegated ? `${chosen} (${by}, left to the agent)` : `${chosen} (${by})`,
		unregisteredPresser:
			"You can't answer because you aren't registered. Tell the agent your GitHub username in the thread to link it",
		noLongerAccepting: "This request no longer takes answers",
		noQuestionsInResult: "The planner's result has no open points",
		noWaitingQuestion: "No question in this thread is waiting for an answer",
		requestNotInThread: "This request isn't in this thread",
		questionNotInRequest: (questionId: string) =>
			`Question ${questionId} isn't in this request. Re-planning may have dropped it`,
		unknownOption: (questionId: string, optionId: string, known: string) =>
			`Question ${questionId} has no option ${optionId} (options: ${known})`,
		blankText: "The free-form answer is empty",
		questionWithoutId: "A question from the planner has no ID",
		repeatedQuestionId: (questionId: string) =>
			`The planner used question ID ${questionId} more than once`,
		questionWithoutOptions: (questionId: string) =>
			`The planner's question ${questionId} has no options`,
		repeatedOptionIds: (questionId: string) =>
			`The planner's question ${questionId} uses an option ID more than once`,
		recommendationNotAnOption: (questionId: string, recommended: string) =>
			`The recommended option ${recommended} of the planner's question ${questionId} isn't one of its options`,
		unregisteredAnswerer:
			"This person isn't registered, so their answer can't be recorded",
		closedForTool:
			"This request no longer takes answers (it is being re-planned, or was already filed or cancelled)",
		optionWithDescription: (label: string, description: string) =>
			`${label} (${description})`,
		recordedButNotPosted: (recorded: string, error: string) =>
			`Recorded "${recorded}", but couldn't post the answers to the parent issue: ${error}`,
		recordedAndReplanning: (recorded: string) =>
			`Recorded "${recorded}". All questions are answered, so the request is being re-planned`,
		recorded: (recorded: string, remaining: number) => {
			if (remaining === 0) {
				return `Recorded "${recorded}"`;
			}
			return remaining === 1
				? `Recorded "${recorded}" (1 question left)`
				: `Recorded "${recorded}" (${remaining} questions left)`;
		},
	},
});
