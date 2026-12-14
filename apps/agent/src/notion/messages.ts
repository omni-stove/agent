import { dictionary } from "../i18n/locale";

/**
 * The reasons a Notion page cannot be created or appended to (`DocumentWriteError`'s message from
 * `NotionApiPageWriter`), which `create_notion_page` and `notion_page` relay to the thread.
 *
 * @example
 *   notionWriterWords(locale).notShared;
 */
export const notionWriterWords = dictionary({
	ja: {
		notConfigured: "Notion はまだ設定されていません",
		emptyTitle: "ページのタイトルが空です",
		notShared:
			"Notion の integration に親のページかデータベースが共有されていません。親の「接続」に agent を追加してください",
		rateLimited:
			"Notion の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
		unreachable:
			"Notion に接続できませんでした。しばらくしてからやり直してください",
		noAnswer: (status: number) =>
			`Notion の API が応答しませんでした（${status}）。しばらくしてからやり直してください`,
		noTitleColumn:
			"親のデータベースにタイトルの列がないため、ページを作れません。別のページかデータベースを親にしてください",
		leftHalfWritten: (url: string, reason: string) =>
			`本文の途中までしか書き込めませんでした。途中までのページが残っているので、Notion で削除してください: ${url}\n${reason}`,
		trashedHalfWritten: (reason: string) =>
			`本文の途中で書き込めなくなったため、作りかけのページをゴミ箱に移しました。${reason}`,
		notUrl: (url: string) =>
			`${url} は URL として読めません。親にする Notion のページかデータベースのリンクを渡してください`,
		notParentLink:
			"親にする Notion のページかデータベースのリンク（「リンクをコピー」で取れるもの）を渡してください",
		trashed:
			"親の Notion のページかデータベースがゴミ箱にあるため、その下にページを作れません。Notion で元に戻すか、別の親を指定してください",
		cannotRead:
			"Notion の integration にコンテンツを読む権限がありません。管理者に integration の「コンテンツを読み取る」を有効にしてもらってください",
		cannotInsert:
			"Notion の integration にコンテンツを挿入する権限がありません。管理者に integration の「コンテンツを挿入」を有効にしてもらってください",
		failed: (code: string) => `Notion にページを作れませんでした（${code}）`,
		notPageUrl: (url: string) =>
			`${url} は URL として読めません。追記する Notion のページのリンクを渡してください`,
		notPageLink:
			"追記する Notion のページのリンク（「リンクをコピー」で取れるもの）を渡してください",
		databaseNotPage:
			"Notion のデータベースには追記できません。データベースの中のページのリンクを渡してください",
		pageNotShared:
			"Notion の integration にそのページが共有されていません。ページの「接続」に agent を追加してください",
		pageTrashed:
			"その Notion のページはゴミ箱にあるため、追記できません。Notion で元に戻してからやり直してください",
		nothingToAppend: "追記する内容が空です",
		appendedPartly: (url: string, reason: string) =>
			`途中までしか追記できませんでした。途中までの内容がページに残っています: ${url}\n${reason}`,
		appendFailed: (code: string) =>
			`Notion のページに追記できませんでした（${code}）`,
	},
	en: {
		notConfigured: "Notion is not set up yet",
		emptyTitle: "The page title is empty",
		notShared:
			"The parent page or database isn't shared with the Notion integration. Add agent under the parent's Connections",
		rateLimited:
			"The Notion API's rate limit was reached. Try again in a while",
		unreachable: "Couldn't connect to Notion. Try again in a while",
		noAnswer: (status: number) =>
			`The Notion API didn't respond (${status}). Try again in a while`,
		noTitleColumn:
			"The parent database has no title column, so the page can't be created. Use another page or database as the parent",
		leftHalfWritten: (url: string, reason: string) =>
			`Only part of the content could be written. The partly written page is still there, so delete it in Notion: ${url}\n${reason}`,
		trashedHalfWritten: (reason: string) =>
			`Writing stopped partway through the content, so the unfinished page was moved to the trash. ${reason}`,
		notUrl: (url: string) =>
			`${url} is not a valid URL. Pass the link to the Notion page or database to create the page under`,
		notParentLink:
			'Pass the link to the Notion page or database to create the page under (the one "Copy link" gives)',
		trashed:
			"The parent Notion page or database is in the trash, so no page can be created under it. Restore it in Notion, or choose another parent",
		cannotRead:
			'The Notion integration has no permission to read content. Ask an administrator to turn on the integration\'s "Read content" capability',
		cannotInsert:
			'The Notion integration has no permission to insert content. Ask an administrator to turn on the integration\'s "Insert content" capability',
		failed: (code: string) => `Couldn't create the page in Notion (${code})`,
		notPageUrl: (url: string) =>
			`${url} is not a valid URL. Pass the link to the Notion page to add to`,
		notPageLink:
			'Pass the link to the Notion page to add to (the one "Copy link" gives)',
		databaseNotPage:
			"Nothing can be added to a Notion database. Pass the link to a page in the database",
		pageNotShared:
			"The page isn't shared with the Notion integration. Add agent under the page's Connections",
		pageTrashed:
			"The Notion page is in the trash, so nothing can be added to it. Restore it in Notion and try again",
		nothingToAppend: "There is nothing to add",
		appendedPartly: (url: string, reason: string) =>
			`Only part of the content could be added. What was added is still on the page: ${url}\n${reason}`,
		appendFailed: (code: string) =>
			`Couldn't add to the page in Notion (${code})`,
	},
});

/** The words of one locale; see {@link notionWriterWords}. */
export type NotionWriterWords = ReturnType<typeof notionWriterWords>;
