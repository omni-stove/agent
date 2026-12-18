import { dictionary } from "../i18n/locale";

/**
 * The reasons a Google file cannot be created or a Google Docs or Sheets file added to (`DocumentWriteError`'s message
 * from `GoogleDriveFileWriter`), which `google_file` relays to the thread. `api` is
 * the API's own name (`Drive API`, `Sheets API`, `Slides API`, `Docs API`).
 *
 * @example
 *   googleWriterWords(locale).apiDisabled("Sheets API");
 */
export const googleWriterWords = dictionary({
	ja: {
		notLinked:
			"Google にファイルを作るには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください",
		insufficientScope:
			"Google にファイルを作る権限がありません。もう一度「Google と連携して」と頼み、ファイルの作成も許可してください",
		unauthorized:
			"Google の認証が通りませんでした。もう一度「Google と連携して」と頼んで Google アカウントを紐付け直してください",
		rateLimited:
			"Google の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
		unreachable:
			"Google に接続できませんでした。しばらくしてからやり直してください",
		storageQuota:
			"Google ドライブの保存容量が足りないため、ファイルを作れません。ドライブの空きを作ってからやり直してください",
		leftEmpty: (reason: string, title: string, url: string) =>
			`ファイルは作りましたが、中身を書き込めませんでした。${reason}\n中身の無いファイルがあなたのドライブに残っています: ${title}\n${url}`,
		noAnswer: (api: string, status: number) =>
			`Google の ${api} が応答しませんでした（${status}）。しばらくしてからやり直してください`,
		noFileId: (api: string) =>
			`Google の ${api} がファイルの ID を返しませんでした。しばらくしてからやり直してください`,
		apiDisabled: (api: string) =>
			`Google Cloud のプロジェクトで ${api} が有効になっていないため、ファイルを作れません。管理者に ${api} を有効にしてもらってください`,
		refused: (detail: string) =>
			`Google がファイルの作成を断りました（${detail}）`,
		serverError: (detail: string) =>
			`Google でエラーが起きたため、ファイルを作れませんでした（${detail}）。しばらくしてからやり直してください`,
		notAccepted: (detail: string) =>
			`Google がファイルの作成を受け付けませんでした（${detail}）`,
		notDocumentUrl: (url: string) =>
			`${url} は URL として読めません。追記する Google ドキュメントのリンクを渡してください`,
		notDocumentLink:
			"追記する Google ドキュメントのリンク（https://docs.google.com/document/d/...）を渡してください",
		notDocument:
			"文章を追記できるのは Google ドキュメントだけです。スプレッドシートには行の追加を頼んでください。スライドには追記できません",
		nothingToAppend: "追記する内容が空です",
		noDocumentBody:
			"Google の Docs API がドキュメントの本文を返しませんでした。しばらくしてからやり直してください",
		insufficientDocumentsScope:
			"Google ドキュメントに追記する権限がありません。もう一度「Google と連携して」と頼み、ドキュメントの編集も許可してください",
		appendApiDisabled: (api: string) =>
			`Google Cloud のプロジェクトで ${api} が有効になっていないため、ドキュメントに追記できません。管理者に ${api} を有効にしてもらってください`,
		cannotOpenDocument: (detail: string) =>
			`その Google ドキュメントが見つからないか、あなたのアカウントに編集する権限がありません（${detail}）`,
		appendServerError: (detail: string) =>
			`Google でエラーが起きたため、ドキュメントに追記できませんでした（${detail}）。しばらくしてからやり直してください`,
		appendNotAccepted: (detail: string) =>
			`Google がドキュメントへの追記を受け付けませんでした（${detail}）。リンクが Google ドキュメントのものか確かめてください`,
		notSpreadsheetUrl: (url: string) =>
			`${url} は URL として読めません。行を足す Google スプレッドシートのリンクを渡してください`,
		notSpreadsheetLink:
			"行を足す Google スプレッドシートのリンク（https://docs.google.com/spreadsheets/d/...）を渡してください",
		notSpreadsheet: "行を足せるのは Google スプレッドシートだけです",
		whichSheet: (titles: readonly string[]) =>
			`どのシートに足すかを指定してください。このファイルのシート: ${titles.join("、")}`,
		noSuchSheet: (title: string, titles: readonly string[]) =>
			`シート「${title}」がありません。このファイルのシート: ${titles.join("、")}`,
		noHeader: (sheet: string) =>
			`シート「${sheet}」の上の方に見出しの行が見つからないため、どの列に入れるか決められません`,
		noSuchColumns: (
			sheet: string,
			missing: readonly string[],
			columns: readonly string[],
		) =>
			`シート「${sheet}」の見出しと合わない列があります${missing.length === 0 ? "" : `: ${missing.join("、")}`}。実際の見出し: ${columns.join("、")}`,
		duplicateColumn: (sheet: string, column: string) =>
			`シート「${sheet}」に見出し「${column}」の列が複数あり、どちらに入れるか決められません`,
		insufficientSheetsScope:
			"Google スプレッドシートに行を足す権限がありません。もう一度「Google と連携して」と頼み、スプレッドシートの編集も許可してください",
		sheetApiDisabled: (api: string) =>
			`Google Cloud のプロジェクトで ${api} が有効になっていないため、スプレッドシートに行を足せません。管理者に ${api} を有効にしてもらってください`,
		cannotOpenSpreadsheet: (detail: string) =>
			`その Google スプレッドシートが見つからないか、あなたのアカウントに開く権限がありません（${detail}）`,
		cannotEditSpreadsheet: (detail: string) =>
			`その Google スプレッドシートに行を足せませんでした（${detail}）。あなたのアカウントで編集できるファイルなら、もう一度「Google と連携して」と頼み、スプレッドシートの編集も許可してください`,
		sheetServerError: (detail: string) =>
			`Google でエラーが起きたため、スプレッドシートに行を足せませんでした（${detail}）。しばらくしてからやり直してください`,
		rowsNotAccepted: (detail: string) =>
			`Google がスプレッドシートへの行の追加を受け付けませんでした（${detail}）。Excel 形式のままのファイルや、保護されたシートには足せません`,
		rowsUnconfirmed:
			"Google から結果が返らず、行を足せたかどうか分かりません。二重に足さないよう、やり直す前にスプレッドシートを確かめてください",
	},
	en: {
		notLinked:
			'To create files on Google, first ask to "connect Google" and link your Google account',
		insufficientScope:
			'There is no permission to create files on Google. Ask to "connect Google" again and allow creating files too',
		unauthorized:
			'Google didn\'t accept the sign-in. Ask to "connect Google" again and link your Google account again',
		rateLimited:
			"The Google API's rate limit was reached. Try again in a while",
		unreachable: "Couldn't connect to Google. Try again in a while",
		storageQuota:
			"Your Google Drive is out of storage, so the file can't be created. Free up space on Drive and try again",
		leftEmpty: (reason: string, title: string, url: string) =>
			`The file was created, but its content couldn't be written. ${reason}\nAn empty file was left in your Drive: ${title}\n${url}`,
		noAnswer: (api: string, status: number) =>
			`Google's ${api} didn't respond (${status}). Try again in a while`,
		noFileId: (api: string) =>
			`Google's ${api} didn't return the file's ID. Try again in a while`,
		apiDisabled: (api: string) =>
			`The ${api} isn't enabled in the Google Cloud project, so the file can't be created. Ask an administrator to enable the ${api}`,
		refused: (detail: string) =>
			`Google refused to create the file (${detail})`,
		serverError: (detail: string) =>
			`An error occurred at Google, so the file couldn't be created (${detail}). Try again in a while`,
		notAccepted: (detail: string) =>
			`Google didn't accept the request to create the file (${detail})`,
		notDocumentUrl: (url: string) =>
			`${url} is not a valid URL. Pass the link to the Google Docs file to add to`,
		notDocumentLink:
			"Pass the link to the Google Docs file to add to (https://docs.google.com/document/d/...)",
		notDocument:
			"Text can only be added to Google Docs files. For a Sheets file, ask to add rows; Slides files can't be added to",
		nothingToAppend: "There is nothing to add",
		noDocumentBody:
			"Google's Docs API didn't return the document's body. Try again in a while",
		insufficientDocumentsScope:
			'There is no permission to add to Google Docs files. Ask to "connect Google" again and allow editing documents too',
		appendApiDisabled: (api: string) =>
			`The ${api} isn't enabled in the Google Cloud project, so nothing can be added to the document. Ask an administrator to enable the ${api}`,
		cannotOpenDocument: (detail: string) =>
			`The Google Docs file wasn't found, or your account can't edit it (${detail})`,
		appendServerError: (detail: string) =>
			`An error occurred at Google, so nothing could be added to the document (${detail}). Try again in a while`,
		appendNotAccepted: (detail: string) =>
			`Google didn't accept adding to the document (${detail}). Check that the link is to a Google Docs file`,
		notSpreadsheetUrl: (url: string) =>
			`${url} is not a valid URL. Pass the link to the Google Sheets file to add rows to`,
		notSpreadsheetLink:
			"Pass the link to the Google Sheets file to add rows to (https://docs.google.com/spreadsheets/d/...)",
		notSpreadsheet: "Rows can only be added to Google Sheets files",
		whichSheet: (titles: readonly string[]) =>
			`Say which sheet to add to. The sheets in this file: ${titles.join(", ")}`,
		noSuchSheet: (title: string, titles: readonly string[]) =>
			`There is no sheet "${title}". The sheets in this file: ${titles.join(", ")}`,
		noHeader: (sheet: string) =>
			`No header row was found near the top of the sheet "${sheet}", so there is no telling which columns to fill`,
		noSuchColumns: (
			sheet: string,
			missing: readonly string[],
			columns: readonly string[],
		) =>
			`Some columns don't match the header of the sheet "${sheet}"${missing.length === 0 ? "" : `: ${missing.join(", ")}`}. The actual header: ${columns.join(", ")}`,
		duplicateColumn: (sheet: string, column: string) =>
			`The sheet "${sheet}" has more than one column "${column}", so there is no telling which to fill`,
		insufficientSheetsScope:
			'There is no permission to add rows to Google Sheets files. Ask to "connect Google" again and allow editing spreadsheets too',
		sheetApiDisabled: (api: string) =>
			`The ${api} isn't enabled in the Google Cloud project, so no rows can be added to the spreadsheet. Ask an administrator to enable the ${api}`,
		cannotOpenSpreadsheet: (detail: string) =>
			`The Google Sheets file wasn't found, or your account can't open it (${detail})`,
		cannotEditSpreadsheet: (detail: string) =>
			`No rows could be added to the Google Sheets file (${detail}). If your account can edit it, ask to "connect Google" again and allow editing spreadsheets too`,
		sheetServerError: (detail: string) =>
			`An error occurred at Google, so no rows could be added to the spreadsheet (${detail}). Try again in a while`,
		rowsNotAccepted: (detail: string) =>
			`Google didn't accept adding rows to the spreadsheet (${detail}). Rows can't be added to a file still in Excel format or to a protected sheet`,
		rowsUnconfirmed:
			"Google didn't return a result, so it isn't known whether the rows were added. Check the spreadsheet before trying again, so they aren't added twice",
	},
});

/** The words of one locale; see {@link googleWriterWords}. */
export type GoogleWriterWords = ReturnType<typeof googleWriterWords>;
