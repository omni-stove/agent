import { dictionary } from "../../i18n/locale";

/** The kind of Google file `google_file`'s `create_doc`, `create_sheet` or `create_slides` creates. */
export type GoogleFileKind = "document" | "spreadsheet" | "presentation";

/**
 * The words of `notion_page`'s `create`: the reasons it refuses the input (`ToolError`) and the `reply` it posts.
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
 * The words of `notion_page`'s `append` and of its unknown operations: the reasons it refuses the input
 * (`ToolError`) and the `reply` it posts. `create` uses {@link createNotionPageWords}.
 *
 * @example
 *   notionPageWords(locale).appended(page.title, page.url);
 */
export const notionPageWords = dictionary({
	ja: {
		unknownOperation: (given: string, allowed: readonly string[]) =>
			`operation は ${allowed.join("・")} のどれかで指定してください: ${given}`,
		emptyPage: "追記する Notion のページのリンクが空です",
		emptyContent: "追記する内容が空です",
		appended: (title: string, url: string) =>
			`Notion のページに追記しました${title === "" ? "" : `: ${title}`}\n${url}`,
	},
	en: {
		unknownOperation: (given: string, allowed: readonly string[]) =>
			`Give the operation as one of ${allowed.join(", ")}: ${given}`,
		emptyPage: "The link to the Notion page to add to is empty",
		emptyContent: "There is nothing to add",
		appended: (title: string, url: string) =>
			`Added to the Notion page${title === "" ? "" : `: ${title}`}\n${url}`,
	},
});

/**
 * The words of `google_file`'s `append_doc` and of its unknown operations: the reasons it refuses the input
 * (`ToolError`) and the `reply` it posts. The create operations use {@link createGoogleFileWords}.
 *
 * @example
 *   googleDocWords(locale).appended(document.title, document.url);
 */
export const googleDocWords = dictionary({
	ja: {
		unknownOperation: (given: string, allowed: readonly string[]) =>
			`operation は ${allowed.join("・")} のどれかで指定してください: ${given}`,
		emptyDocument: "追記する Google ドキュメントのリンクが空です",
		emptyContent: "追記する内容が空です",
		appended: (title: string, url: string) =>
			`Google ドキュメントに追記しました${title === "" ? "" : `: ${title}`}\n${url}`,
	},
	en: {
		unknownOperation: (given: string, allowed: readonly string[]) =>
			`Give the operation as one of ${allowed.join(", ")}: ${given}`,
		emptyDocument: "The link to the Google Docs file to add to is empty",
		emptyContent: "There is nothing to add",
		appended: (title: string, url: string) =>
			`Added to the Google Docs file${title === "" ? "" : `: ${title}`}\n${url}`,
	},
});

/** The rows `google_file`'s `append_sheet` added, as its reply tells them. */
interface AppendedRows {
	title: string;
	url: string;
	sheetTitle: string;
	rows: readonly (readonly { column: string; value: string }[])[];
}

/** How many of the added rows the reply shows. */
const SHOWN_ROWS = 5;

function rowLines({ rows }: AppendedRows): string[] {
	return rows
		.slice(0, SHOWN_ROWS)
		.map(
			(row) =>
				`- ${row.map(({ column, value }) => `${column}: ${value.replace(/\s+/g, " ")}`).join(" / ")}`,
		);
}

/**
 * The words of `google_file`'s `append_sheet`: the reasons it refuses the input (`ToolError`) and the `reply` it
 * posts, which shows the first {@link SHOWN_ROWS} rows added for the user to check.
 *
 * @example
 *   googleSheetWords(locale).appended(outcome);
 */
export const googleSheetWords = dictionary({
	ja: {
		emptySpreadsheet: "行を足す Google スプレッドシートのリンクが空です",
		noRows: "足す行がありません",
		emptyRow: (number: number) => `${number} 行目に入れる値がありません`,
		appended: (added: AppendedRows) =>
			[
				`Google スプレッドシートに ${added.rows.length} 行足しました: ${added.title}（シート「${added.sheetTitle}」）`,
				...rowLines(added),
				...(added.rows.length > SHOWN_ROWS
					? [`ほか ${added.rows.length - SHOWN_ROWS} 行`]
					: []),
				added.url,
			].join("\n"),
	},
	en: {
		emptySpreadsheet:
			"The link to the Google Sheets file to add rows to is empty",
		noRows: "There are no rows to add",
		emptyRow: (number: number) => `Row ${number} has no values`,
		appended: (added: AppendedRows) =>
			[
				`Added ${added.rows.length} ${added.rows.length === 1 ? "row" : "rows"} to the Google Sheets file: ${added.title} (sheet "${added.sheetTitle}")`,
				...rowLines(added),
				...(added.rows.length > SHOWN_ROWS
					? [`and ${added.rows.length - SHOWN_ROWS} more`]
					: []),
				added.url,
			].join("\n"),
	},
});

/**
 * The words of `google_file`'s `create_doc`, `create_sheet` and `create_slides`: the reasons they refuse the input
 * (`ToolError`) and the `reply` they post.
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
