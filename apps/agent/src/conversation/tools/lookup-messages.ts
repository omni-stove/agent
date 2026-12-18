import { dictionary } from "../../i18n/locale";

/**
 * The reasons `search_messages` refuses a search (`ToolError`).
 *
 * @example
 *   searchMessagesWords(locale).badDay("after");
 */
export const searchMessagesWords = dictionary({
	ja: {
		emptyQuery: "検索する言葉が空です",
		tooLong: "検索する言葉が長すぎます。短いキーワードにしてください",
		reversed: "検索する期間の始まりが終わりより後になっています",
		badDay: (name: string) => `${name} は YYYY-MM-DD の形で渡してください`,
	},
	en: {
		emptyQuery: "The words to search for are empty",
		tooLong: "The words to search for are too long. Use short keywords",
		reversed: "The start of the period to search is after its end",
		badDay: (name: string) => `Pass ${name} as YYYY-MM-DD`,
	},
});

/**
 * The reasons `web_search` gives no answer (`ToolError`).
 *
 * @example
 *   webSearchWords(locale).refused;
 */
export const webSearchWords = dictionary({
	ja: {
		failed: "Web 検索に失敗しました。しばらくしてからやり直してください",
		refused: "この内容は Web で調べられませんでした",
		noAnswer: "Web 検索で答えが見つかりませんでした",
		questionMissing: "調べる質問 question を書いてください",
		xFailed: "X の検索に失敗しました。しばらくしてからやり直してください",
		xRefused: "この内容は X で調べられませんでした",
		xNoAnswer: "X の検索で答えが見つかりませんでした",
		xUnverified:
			"X の検索は出典の投稿を返さなかったため、この答えは投稿で確かめられていません",
		xBadQuery: (reason: string) =>
			`X の検索の条件が正しくありません（${reason}）。期間は YYYY-MM-DD、アカウントは @ の後の名前で、10 件までにしてください`,
	},
	en: {
		failed: "The web search failed. Try again in a while",
		refused: "This couldn't be looked up on the web",
		noAnswer: "The web search found no answer",
		questionMissing: "Give the question to research as question",
		xFailed: "The X search failed. Try again in a while",
		xRefused: "This couldn't be looked up on X",
		xNoAnswer: "The X search found no answer",
		xUnverified:
			"The X search returned no posts as sources, so this answer is not confirmed by any post",
		xBadQuery: (reason: string) =>
			`The X search conditions are invalid (${reason}). Pass days as YYYY-MM-DD and up to 10 accounts by the name after @`,
	},
});

/**
 * The reasons `read_web_page` refuses a link before reading it (`ToolError`).
 *
 * @example
 *   readWebPageWords(locale).notInSources;
 */
export const readWebPageWords = dictionary({
	ja: {
		emptyLink: "ページのリンクが空です",
		notInSources:
			"投稿や検索結果に出ていないリンクは読めません。読みたいページのリンクを貼ってください",
		pdfTooMuch:
			"このやり取りで読んだ PDF の合計が 20 MB を超えるため、この PDF は読めません",
	},
	en: {
		emptyLink: "The page link is empty",
		notInSources:
			"Only links in the posts or search results can be read. Paste the link of the page to read",
		pdfTooMuch:
			"The PDFs read in this turn would exceed 20 MB in total, so this PDF cannot be read",
	},
});

/**
 * The reasons `chat_thread` refuses a call before reading (`ToolError`): an operation it does not offer, or an
 * empty link for `read_linked`.
 *
 * @example
 *   chatThreadWords(locale).emptyLink;
 */
export const chatThreadWords = dictionary({
	ja: {
		emptyLink: "Slack のリンクが空です",
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
	},
	en: {
		emptyLink: "The Slack link is empty",
		unknownOperation: (given: string, operations: readonly string[]) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
	},
});
