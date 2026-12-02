import { dictionary } from "../i18n/locale";

/**
 * The reasons a Google file cannot be created (`DocumentWriteError`'s message from `GoogleDriveFileWriter`), which
 * the `create_google_*` tools relay to the thread. `api` is the API's own name (`Drive API`, `Sheets API`,
 * `Slides API`).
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
	},
});

/** The words of one locale; see {@link googleWriterWords}. */
export type GoogleWriterWords = ReturnType<typeof googleWriterWords>;
