import { dictionary } from "../i18n/locale";

/**
 * What a conversation turn tells the thread without the model's words: why a request tool is not offered (shown
 * to the model as `unavailable_tools`, for it to relay), the fixed replies of a turn the model could not finish,
 * and what the model is told of a tool it cannot call or that failed without a reason meant for users.
 *
 * @example
 *   conversationWords(locale).toolsDone(["propose_plan"]);
 */
export const conversationWords = dictionary({
	ja: {
		noRequest: "このスレッドにはまだ依頼がありません",
		cancelled: "このスレッドの依頼は取り消されています。新しく依頼してください",
		creatingIssue:
			"親 Issue を作っている途中です。少し待ってからやり直してください",
		notFiledYet:
			"このスレッドには起票した依頼がありません。依頼をしてから頼んでください",
		filedReferences:
			"依頼はもう起票済みのため、判断材料を足したり外したりしても計画は変わりません",
		filedCancel:
			"起票済みの依頼は取り消せません。子 Issue を閉じる・PR を draft に戻すのは GitHub で行ってください",
		unfiledRetry:
			"依頼はまだ計画中か回答待ちで、worker が動く Issue が起票されていません",
		heldRetry:
			"依頼は起票しただけで、planner も worker も動かしていません。やり直す作業がありません",
		slackSearchNeedsMention:
			"Slack の検索は、このスレッドで一度 @agent をつけて投稿した人だけが頼めます。@agent をつけてもう一度頼んでください",
		refused: "答えられませんでした",
		modelUnavailable:
			"会話のモデルを呼び出せませんでした。しばらくしてからやり直してください",
		tooManyRounds:
			"やり取りが長くなりすぎたため、途中で止めました。もう一度お願いします",
		unreadableFile: "このファイルは会話のモデルに渡せませんでした",
		unreadableToolResult:
			"読んだ PDF を会話のモデルに渡せませんでした（ページが多すぎる、暗号化されているなど）。必要なページだけを抜き出して、ファイルとして送ってください",
		toolUnavailable: (name: string) => `${name} はこのターンでは使えません`,
		toolsDone: (names: readonly string[]) =>
			`${names.join("、")} は実行済みです。返答の生成だけ失敗しました。同じ依頼をやり直す必要はありません`,
		toolPartlyFailed: (name: string, reason: string) =>
			`${name} は途中で失敗しました: ${reason}`,
		internalToolError:
			"agent の内部でエラーが起きたため、この操作はできませんでした。しばらくしてからやり直してください",
	},
	en: {
		noRequest: "This thread has no request yet",
		cancelled: "This thread's request was cancelled. Make a new request",
		creatingIssue:
			"The parent issue is still being created. Wait a moment and try again",
		notFiledYet:
			"This thread has no filed request. Make a request first, then ask again",
		filedReferences:
			"The request is already filed, so adding or removing materials won't change the plan",
		filedCancel:
			"A filed request can't be cancelled. Close its sub-issues or turn its pull requests back to drafts on GitHub",
		unfiledRetry:
			"The request is still being planned or waiting for answers, so no issue for a worker has been filed yet",
		heldRetry:
			"The request was only filed, and neither the planner nor a worker was started on it, so there is no work to retry",
		slackSearchNeedsMention:
			"Only someone who has mentioned @agent in this thread can search Slack. Mention @agent and ask again",
		refused: "I couldn't answer that",
		modelUnavailable:
			"Couldn't reach the conversation model. Try again in a while",
		tooManyRounds:
			"The exchange got too long, so I stopped partway. Please ask again",
		unreadableFile: "This file couldn't be passed to the conversation model",
		unreadableToolResult:
			"The PDF that was read couldn't be passed to the conversation model (too many pages, encrypted, or similar). Send just the pages you need as a file",
		toolUnavailable: (name: string) => `${name} can't be used in this turn`,
		toolsDone: (names: readonly string[]) =>
			`${names.join(", ")} ${names.length === 1 ? "was" : "were"} done. Only writing the reply failed, so there is no need to ask again`,
		toolPartlyFailed: (name: string, reason: string) =>
			`${name} failed partway: ${reason}`,
		internalToolError:
			"An internal error in the agent kept this from being done. Try again in a while",
	},
});

/** The words of one locale; see {@link conversationWords}. */
export type ConversationWords = ReturnType<typeof conversationWords>;
