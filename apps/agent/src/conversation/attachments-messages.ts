import { dictionary } from "../i18n/locale";

/**
 * The reasons a file attached to the turn's posts is not read (`TurnAttachments.unread`) or cannot be made a
 * material (`attachmentSnapshot`'s `ToolError`).
 *
 * @example
 *   attachmentWords(locale).noSuchFile(3, files.length);
 */
export const attachmentWords = dictionary({
	ja: {
		tooMany: (max: number) => `1 回に読めるファイルは ${max} 件までです`,
		overTurnBudget: "この投稿のファイルを合わせた大きさが上限を超えます",
		notFetched: (name: string) => `「${name}」を取得できませんでした`,
		unreadableKind: "画像・PDF・テキスト以外のファイルは読めません",
		overLimit: (limit: string) => `${limit} を超えるため読めません`,
		empty: "中身が空のため読めません",
		noFiles:
			"この投稿にはファイルが付いていません。資料にするファイルは依頼と同じ投稿に付けてください",
		noSuchFile: (number: number, count: number) =>
			`${number} 番のファイルはありません。付いているのは ${count} 件です`,
	},
	en: {
		tooMany: (max: number) => `Up to ${max} files can be read at a time`,
		overTurnBudget: "The files of this post together are over the size limit",
		notFetched: (name: string) => `Couldn't get "${name}"`,
		unreadableKind: "Only images, PDFs and text files can be read",
		overLimit: (limit: string) => `It's over ${limit}, so it can't be read`,
		empty: "It's empty, so it can't be read",
		noFiles:
			"No file is attached to this post. Attach the files for the materials to the same post as the request",
		noSuchFile: (number: number, count: number) =>
			`There is no file ${number}. ${count === 1 ? "Only 1 file is" : `${count} files are`} attached`,
	},
});
