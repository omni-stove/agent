import { dictionary } from "../i18n/locale";

/**
 * The words of the document folders: what `document_folder` replies and refuses, and why the search could not read a
 * document it found.
 *
 * @example
 *   documentFolderWords(locale).added(folder.name, url);
 */
export const documentFolderWords = dictionary({
	ja: {
		added: (name: string, url: string) =>
			[
				`文書を探すフォルダに「${name}」を登録しました: ${url}`,
				"このフォルダとその下のフォルダにある文書は、探した人が見られれば、タイトル・リンク・中身の抜粋が探した公開チャンネルに出ます。チャンネルの誰にでも見えてよい文書だけを置いてください",
			].join("\n"),
		removed: (name: string, url: string) =>
			`文書を探すフォルダから「${name}」を外しました: ${url}`,
		listed: (count: number) => `文書を探すフォルダは ${count} 件です`,
		listLine: (name: string, url: string, sharedDrive: boolean) =>
			`- ${name}${sharedDrive ? "（共有ドライブ）" : ""}: ${url}`,
		none:
			"文書を探すフォルダはまだ登録されていません。管理者が「この共有フォルダを文書の検索先に登録して」とリンクを添えて頼むと登録できます",
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
		folderMissing: "Google ドライブのフォルダのリンクを指定してください",
		notFolderLink: (given: string) =>
			`${given} は Google ドライブのフォルダのリンクとして読めません。ドライブでフォルダを開いたときのアドレス（https://drive.google.com/drive/folders/...）を渡してください`,
		notFolder:
			"そのリンクはフォルダではなくファイルを指しています。ファイルが入っているフォルダのリンクを渡してください",
		adminNotLinked:
			"フォルダを確かめるには、登録する人が Google と連携している必要があります。先に「Google と連携して」と頼んでください",
		adminCannotSee:
			"登録しようとした人がそのフォルダを見られないか、フォルダが見つからないかゴミ箱にあります。フォルダを開けるか確かめてください",
		alreadyAdded: (name: string) =>
			`「${name}」はもう文書を探すフォルダに登録されています`,
		full: (max: number) =>
			`文書を探すフォルダは ${max} 件まで登録できます。要らなくなったものを外してから、もう一度頼んでください`,
		notAdded: (url: string) =>
			`${url} は文書を探すフォルダに登録されていません`,
		unsupportedKind: (mimeType: string) =>
			`この種類のファイル（${mimeType}）は中身を読みません。読むのは Google ドキュメントとスプレッドシートだけです`,
	},
	en: {
		added: (name, url) =>
			[
				`Registered "${name}" as a folder documents are searched in: ${url}`,
				"The title, link and excerpts of the documents in this folder and the folders under it are posted to the public channel the search is made in, whenever the person searching can open them. Keep only documents anyone in such a channel may see there",
			].join("\n"),
		removed: (name, url) =>
			`Removed "${name}" from the folders documents are searched in: ${url}`,
		listed: (count) =>
			`Documents are searched in ${count} ${count === 1 ? "folder" : "folders"}`,
		listLine: (name, url, sharedDrive) =>
			`- ${name}${sharedDrive ? " (shared drive)" : ""}: ${url}`,
		none:
			"No folder to search documents in is registered yet. An admin can register one by asking to register a shared folder for the document search, with its link",
		unknownOperation: (given, operations) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
		folderMissing: "Give the link to a Google Drive folder",
		notFolderLink: (given) =>
			`${given} cannot be read as a link to a Google Drive folder. Give the address the folder opens at on Drive (https://drive.google.com/drive/folders/...)`,
		notFolder:
			"That link is to a file, not a folder. Give the link to the folder the file is in",
		adminNotLinked:
			"To check the folder, the person registering it needs Google linked. Ask to link Google first",
		adminCannotSee:
			"The person registering it cannot see that folder, or it does not exist or is in the trash. Check that the folder opens",
		alreadyAdded: (name) =>
			`"${name}" is already a folder documents are searched in`,
		full: (max) =>
			`Up to ${max} folders can be registered for the document search. Remove one no longer needed, then ask again`,
		notAdded: (url) => `${url} is not a folder documents are searched in`,
		unsupportedKind: (mimeType) =>
			`The content of this kind of file (${mimeType}) is not read. Only Google Docs and Sheets are`,
	},
});
