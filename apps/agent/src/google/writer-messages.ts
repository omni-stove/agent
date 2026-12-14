import { dictionary } from "../i18n/locale";

/**
 * The reasons a Google file cannot be created or a Google Docs file appended to (`DocumentWriteError`'s message
 * from `GoogleDriveFileWriter`), which the `create_google_*` tools and `google_doc` relay to the thread. `api` is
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
			"追記できるのは Google ドキュメントだけです。スプレッドシートとスライドには追記できません",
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
			"Only Google Docs files can be added to; Sheets and Slides files can't",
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
	},
});

/** The words of one locale; see {@link googleWriterWords}. */
export type GoogleWriterWords = ReturnType<typeof googleWriterWords>;
