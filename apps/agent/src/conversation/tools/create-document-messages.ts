import { dictionary } from "../../i18n/locale";

/** The kind of Google file a `create_google_*` tool creates. */
export type GoogleFileKind = "document" | "spreadsheet" | "presentation";

/**
 * The words of `create_notion_page`: the reasons it refuses the input (`ToolError`) and the `reply` it posts.
 *
 * @example
 *   createNotionPageWords(locale).created(page.title, page.url);
 */
export const createNotionPageWords = dictionary({
	ja: {
		emptyParent: "親にする Notion のページかデータベースのリンクが空です",
		emptyTitle: "ページのタイトルが空です",
		created: (title: string, url: string) =>
			`Notion にページを作りました: ${title}\n${url}`,
	},
	en: {
		emptyParent:
			"The link to the Notion page or database to create under is empty",
		emptyTitle: "The page title is empty",
		created: (title: string, url: string) =>
			`Created a Notion page: ${title}\n${url}`,
	},
});

/**
 * The words of the `create_google_*` tools: the reasons they refuse the input (`ToolError`) and the `reply` they
 * post.
 *
 * @example
 *   createGoogleFileWords(locale).created("document", file.sharedDomain, file.title, file.url);
 */
export const createGoogleFileWords = dictionary({
	ja: {
		created: (
			kind: GoogleFileKind,
			sharedDomain: string | null,
			title: string,
			url: string,
		) =>
			`Google ${{ document: "ドキュメント", spreadsheet: "スプレッドシート", presentation: "スライド" }[kind]}を作りました（あなたのドライブにあり、${
				sharedDomain === null
					? "まだ誰にも共有していません"
					: `${sharedDomain} の人はリンクから閲覧できます`
			}）: ${title}\n${url}`,
		emptyName: "ファイルの名前が空です",
		emptyDocument: "ドキュメントの中身が空です",
		noSheets: "スプレッドシートのシートが 1 つもありません",
		emptySheetName: (number: number) => `${number} 枚目のシートの名前が空です`,
		duplicateSheet: (name: string) =>
			`シートの名前「${name}」が重なっています。シートごとに別の名前にしてください`,
		rowsNotArray: (name: string) => `シート「${name}」の行が配列ではありません`,
		noSlides: "スライドが 1 枚もありません",
		emptySlide: (number: number) =>
			`${number} 枚目のスライドにタイトルも本文もありません`,
	},
	en: {
		created: (
			kind: GoogleFileKind,
			sharedDomain: string | null,
			title: string,
			url: string,
		) =>
			`Created a Google ${{ document: "Docs", spreadsheet: "Sheets", presentation: "Slides" }[kind]} file in your Drive (${
				sharedDomain === null
					? "not shared with anyone yet"
					: `people at ${sharedDomain} can view it from the link`
			}): ${title}\n${url}`,
		emptyName: "The file name is empty",
		emptyDocument: "The document has no content",
		noSheets: "The spreadsheet has no sheets",
		emptySheetName: (number: number) => `Sheet ${number} has no name`,
		duplicateSheet: (name: string) =>
			`More than one sheet is named "${name}". Give each sheet its own name`,
		rowsNotArray: (name: string) =>
			`The rows of the sheet "${name}" aren't an array`,
		noSlides: "There are no slides",
		emptySlide: (number: number) =>
			`Slide ${number} has neither a title nor a body`,
	},
});
