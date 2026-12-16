import { dictionary } from "../i18n/locale";

/**
 * The words of `web_page`: what it replies, and why it refuses or fails (`ToolError`).
 *
 * @example
 *   webPageWords(locale).published(page.title, url);
 */
export const webPageWords = dictionary({
	ja: {
		published: (title: string, url: string) =>
			`ページ「${title}」を公開しました: ${url}\nこのリンクを知っていれば、社内の人なら誰でも見られます`,
		updated: (title: string, url: string) =>
			`ページ「${title}」を書き直しました。リンクは変わりません: ${url}\n社内の人なら誰でも見られます`,
		withdrawn: (title: string, url: string) =>
			`ページ「${title}」を取り下げました。${url} はもう開けません`,
		listed: (count: number) =>
			`このスレッドで公開しているページは ${count} 件です。どれも社内の人なら誰でも見られます`,
		listLine: (title: string, url: string) => `- ${title}: ${url}`,
		none: "このスレッドで公開しているページはありません",
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
		titleMissing: "ページの題名がありません",
		titleTooLong: (max: number) =>
			`ページの題名は ${max} 文字以内にしてください`,
		contentMissing: "ページに載せる内容がありません",
		contentTooLong: (max: number) =>
			`ページに載せる内容は ${max} 文字以内にしてください`,
		presentationTooLong: (max: number) =>
			`ページの見せ方は ${max} 文字以内にしてください`,
		changesMissing: "ページの直したい点がありません",
		changesTooLong: (max: number) =>
			`ページの直したい点は ${max} 文字以内にしてください`,
		pageMissing:
			"どのページかがわかりません。ページのリンクか ID を指定してください",
		notFound: (page: string) =>
			`${page} という公開中のページはありません。取り下げたか、リンクが違います`,
		notAllowed:
			"このページを直したり取り下げたりできるのは、作った人と agent の管理者だけです",
		failed: "ページを書けませんでした。しばらくしてからやり直してください",
		refused: "この内容ではページを書けませんでした",
		truncated:
			"ページが長くなりすぎて途中で切れたため、公開していません。載せる内容を減らしてください",
		tooLarge: (maxKilobytes: number) =>
			`ページが ${maxKilobytes} KB を超えたため、公開していません。載せる内容を減らしてください`,
		externalLoad:
			"書いたページが外のファイルを読み込もうとしたため、公開していません。もう一度やり直してください",
		htmlMissing:
			"今のページの中身が見つからないため、書き直せません。新しく公開し直してください",
		storeFailed:
			"ページを保存できませんでした。しばらくしてからやり直してください",
	},
	en: {
		published: (title, url) =>
			`Published the page "${title}": ${url}\nAnyone in the company who has this link can see it`,
		updated: (title, url) =>
			`Rewrote the page "${title}". Its link stays the same: ${url}\nAnyone in the company can see it`,
		withdrawn: (title, url) =>
			`Withdrew the page "${title}". ${url} no longer opens`,
		listed: (count) =>
			`This thread has ${count} published ${count === 1 ? "page" : "pages"}. Anyone in the company can see ${count === 1 ? "it" : "them"}`,
		listLine: (title, url) => `- ${title}: ${url}`,
		none: "This thread has no published pages",
		unknownOperation: (given, operations) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
		titleMissing: "The page has no title",
		titleTooLong: (max) => `Keep the page's title within ${max} characters`,
		contentMissing: "Nothing to put on the page was given",
		contentTooLong: (max) =>
			`Keep what goes on the page within ${max} characters`,
		presentationTooLong: (max) =>
			`Keep how the page should look within ${max} characters`,
		changesMissing: "What to change on the page was not given",
		changesTooLong: (max) =>
			`Keep what to change on the page within ${max} characters`,
		pageMissing: "Which page is not clear. Give the page's link or ID",
		notFound: (page) =>
			`There is no published page ${page}. It was withdrawn, or the link is wrong`,
		notAllowed:
			"Only who made this page and the agent's admins can change or withdraw it",
		failed: "The page could not be written. Try again in a while",
		refused: "A page could not be written with this content",
		truncated:
			"The page grew too long and was cut off, so it was not published. Put less on it",
		tooLarge: (maxKilobytes) =>
			`The page went over ${maxKilobytes} KB, so it was not published. Put less on it`,
		externalLoad:
			"The page written tried to load files from elsewhere, so it was not published. Try again",
		htmlMissing:
			"The page's current content was not found, so it cannot be rewritten. Publish it anew",
		storeFailed: "The page could not be saved. Try again in a while",
	},
});
