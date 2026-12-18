import { dictionary } from "../../i18n/locale";

/** The fields of `freee` `create_expense`'s input whose text is checked. */
export type ExpenseField = "title" | "description" | "partner" | "category";

const JA_FIELDS: Record<ExpenseField, string> = {
	title: "件名",
	description: "内容",
	partner: "支払先",
	category: "経費科目",
};

const EN_FIELDS: Record<ExpenseField, string> = {
	title: "the title",
	description: "the description",
	partner: "the payee",
	category: "the expense category",
};

function said(messages: readonly string[]): string {
	return messages.length === 0 ? "" : `（${messages.join(" / ")}）`;
}

function saidEn(messages: readonly string[]): string {
	return messages.length === 0 ? "" : ` (${messages.join(" / ")})`;
}

function orList(items: readonly string[]): string {
	return items.length < 2
		? items.join("")
		: `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

/**
 * The reasons `freee` refuses the input or fails (`ToolError`).
 *
 * @example
 *   freeeExpenseWords(locale).tooLong("title", MAX_TEXT);
 */
export const freeeExpenseWords = dictionary({
	ja: {
		operationInvalid: (operations: readonly string[], value: string) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${value}`,
		notLinked:
			"freee と連携していないため、経費を申請できません。先に「freee と連携して」と頼んでください",
		receiptLeft: (message: string) =>
			`${message}（領収書は freee のファイルボックスに上がっています。やり直すと同じ領収書がもう1つ上がります）`,
		notImageOrPdf: (name: string) =>
			`「${name}」は画像でも PDF でもないため、領収書として上げられません`,
		tooLarge: (name: string, mb: number) =>
			`「${name}」は ${mb} MB を超えるため上げられません。小さくして上げ直してください`,
		unauthorized:
			"freee が連携を受け付けませんでした。もう一度「freee と連携して」と頼んでください",
		forbidden: (messages: readonly string[]) =>
			`freee がこの操作を断りました${said(messages)}。事業所のプランで経費精算が使えるか、あなたに経費申請の権限があるかを freee の管理者に確かめてください`,
		badRequest: (messages: readonly string[]) =>
			`freee が内容を受け付けませんでした${said(messages)}。日付・金額・経費科目を見直してください`,
		rateLimited:
			"freee への問い合わせが短い間に重なったため、freee に止められました。しばらくおいてからやり直してください",
		unavailable:
			"freee から答えが得られませんでした。しばらくしてからやり直してください",
		noReceipt:
			"領収書のファイルが見当たりません。領収書の写真か PDF を、頼む投稿に添えて上げてください",
		fileNumber: (count: number) =>
			`ファイルの番号は 1 から ${count} で指定してください`,
		required: (field: ExpenseField) => `${JA_FIELDS[field]}を指定してください`,
		tooLong: (field: ExpenseField, max: number) =>
			`${JA_FIELDS[field]}は ${max} 文字以内にしてください`,
		badDate: (value: string) =>
			`日付は YYYY-MM-DD で指定してください: ${value}`,
		noSuchDate: (text: string) => `${text} という日付はありません`,
		badAmount: "金額は 1 円以上の整数で指定してください",
	},
	en: {
		operationInvalid: (operations, value) =>
			`Give the operation as ${orList(operations)}: ${value}`,
		notLinked:
			"You haven't linked freee, so the expense can't be filed. First ask me to link freee",
		receiptLeft: (message: string) =>
			`${message} (The receipt is already in freee's file box. Trying again uploads the same receipt once more)`,
		notImageOrPdf: (name: string) =>
			`"${name}" is neither an image nor a PDF, so it can't be uploaded as a receipt`,
		tooLarge: (name: string, mb: number) =>
			`"${name}" is over ${mb} MB, so it can't be uploaded. Make it smaller and upload it again`,
		unauthorized: "freee didn't accept the link. Ask me to link freee again",
		forbidden: (messages: readonly string[]) =>
			`freee refused this${saidEn(messages)}. Ask your freee administrator whether the company's plan includes expense claims and whether you may file expense applications`,
		badRequest: (messages: readonly string[]) =>
			`freee didn't accept the details${saidEn(messages)}. Check the date, amount and expense category`,
		rateLimited:
			"Too many requests reached freee in a short time, so freee stopped them. Wait a while and try again",
		unavailable: "No answer came from freee. Try again in a while",
		noReceipt:
			"No receipt file was found. Upload a photo or PDF of the receipt with the post that asks for it",
		fileNumber: (count: number) => `Give the file number from 1 to ${count}`,
		required: (field: ExpenseField) => `Give ${EN_FIELDS[field]}`,
		tooLong: (field: ExpenseField, max: number) =>
			`Keep ${EN_FIELDS[field]} within ${max} characters`,
		badDate: (value: string) => `Give the date as YYYY-MM-DD: ${value}`,
		noSuchDate: (text: string) => `There is no such date as ${text}`,
		badAmount: "Give the amount as a whole number of 1 yen or more",
	},
});
