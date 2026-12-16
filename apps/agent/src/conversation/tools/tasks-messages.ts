import { dictionary } from "../../i18n/locale";

/**
 * The words the conversation tool `task` shows: the one-line results posted to the
 * thread, the reasons a call is refused or failed (`ToolError`), and the title of a to-do that has none.
 *
 * @example
 *   tasksWords(locale).added("請求書を送る", "2026-12-11");
 */
export const tasksWords = dictionary({
	ja: {
		added: (title: string, due: string | undefined) =>
			due === undefined
				? `ToDo「${title}」を追加しました`
				: `ToDo「${title}」を期限 ${due} で追加しました`,
		updated: (title: string, due: string | undefined) =>
			due === undefined
				? `ToDo「${title}」を変更しました`
				: `ToDo「${title}」を変更しました（期限 ${due}）`,
		completed: (title: string) => `ToDo「${title}」を完了にしました`,
		reopened: (title: string) => `ToDo「${title}」を未完了に戻しました`,
		deleted: "ToDo を削除しました",
		untitled: "（タイトルなし）",
		dateInvalid: (value: string) =>
			`期限は YYYY-MM-DD で指定してください: ${value}`,
		titleMissing: "ToDo のタイトルを指定してください",
		titleTooLong: (max: number) =>
			`ToDo のタイトルが長すぎます。${max} 文字以内にしてください`,
		notesTooLong: (max: number) =>
			`ToDo のメモが長すぎます。${max} 文字以内にしてください`,
		idInvalid: (value: string) =>
			`ToDo の id ${value} が正しくありません。operation list が返す id で指定してください`,
		nothingToChange:
			"変更する項目（タイトル・メモ・期限・完了）を指定してください",
		dueConflict: "期限の指定と期限を外す指定は同時にできません",
		operationInvalid: (value: string) =>
			`operation は list・add・update・delete のどれかで指定してください: ${value}`,
		listNotFound: (name: string, names: string[]) =>
			names.length === 0
				? `ToDo のリスト「${name}」が見つかりません`
				: `ToDo のリスト「${name}」が見つかりません。あるのは${names.map((each) => `「${each}」`).join("")}です`,
		notFound:
			"その ToDo が見つかりません。消されたかもしれないので、operation list で一覧を取り直してください",
		notLinked:
			"Google の ToDo を使えません。ToDo を使うには、Google との連携をやり直して ToDo の許可を付けてから、もう一度頼んでください",
		failed:
			"Google の ToDo を使えませんでした。少し待ってからもう一度頼んでください",
	},
	en: {
		added: (title, due) =>
			due === undefined
				? `Added the to-do "${title}"`
				: `Added the to-do "${title}", due ${due}`,
		updated: (title, due) =>
			due === undefined
				? `Changed the to-do "${title}"`
				: `Changed the to-do "${title}" (due ${due})`,
		completed: (title) => `Marked the to-do "${title}" done`,
		reopened: (title) => `Marked the to-do "${title}" not done`,
		deleted: "Deleted the to-do",
		untitled: "(No title)",
		dateInvalid: (value) => `Give the due date as YYYY-MM-DD: ${value}`,
		titleMissing: "Give the to-do a title",
		titleTooLong: (max) =>
			`The to-do's title is too long. Keep it within ${max} characters`,
		notesTooLong: (max) =>
			`The to-do's notes are too long. Keep them within ${max} characters`,
		idInvalid: (value) =>
			`The to-do id ${value} is not valid. Give an id operation list returned`,
		nothingToChange:
			"Say what to change: the title, the notes, the due date or whether it is done",
		dueConflict: "A due date cannot be set and removed at once",
		operationInvalid: (value) =>
			`Give the operation as list, add, update or delete: ${value}`,
		listNotFound: (name, names) =>
			names.length === 0
				? `There is no to-do list "${name}"`
				: `There is no to-do list "${name}". The lists are ${names.map((each) => `"${each}"`).join(", ")}`,
		notFound:
			"That to-do was not found. It may have been deleted; list the to-dos again with operation list",
		notLinked:
			"Can't use your Google to-dos. To use them, connect Google again with permission for Tasks, then ask again",
		failed: "Couldn't use your Google to-dos. Please ask again in a moment",
	},
});
