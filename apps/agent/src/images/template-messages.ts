import { dictionary } from "../i18n/locale";

/**
 * The words of image templates: what `image_template` replies and refuses, and why `generate_image` cannot draw with
 * one. `summary` is what the template fixes, as one line.
 *
 * @example
 *   imageTemplateWords(locale).deleted(template.name, summary);
 */
export const imageTemplateWords = dictionary({
	ja: {
		saved: (name: string, summary: string) =>
			`画像のテンプレート「${name}」を保存しました（${summary}）。このチャンネルで「${name}のテンプレートで〇〇を描いて」と頼めます`,
		updated: (name: string, summary: string) =>
			`画像のテンプレート「${name}」を変更しました（${summary}）`,
		deleted: (name: string, summary: string) =>
			`画像のテンプレート「${name}」を削除しました（${summary}）`,
		listed: (count: number) =>
			`このチャンネルの画像のテンプレートは ${count} 件です`,
		listLine: (name: string, summary: string) => `- **${name}**: ${summary}`,
		none: "このチャンネルに画像のテンプレートはまだありません",
		separator: "・",
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
		nameMissing: "テンプレートの名前がありません",
		nameTooLong: (max: number) =>
			`テンプレートの名前は ${max} 文字以内にしてください`,
		descriptionTooLong: (max: number) =>
			`テンプレートの説明は ${max} 文字以内にしてください`,
		purposeOfOtherUse: (purpose: string) =>
			`${purpose} はこの用途にはない目的です`,
		empty:
			"テンプレートに残す内容がありません。用途・目的・画風などの説明・形のどれかが要ります",
		nothingToChange: "テンプレートの変える内容がありません",
		exists: (name: string) =>
			`「${name}」という画像のテンプレートはもうあります。変更するか、別の名前にしてください`,
		notFound: (name: string, names: readonly string[]) =>
			names.length === 0
				? `「${name}」という画像のテンプレートはありません。このチャンネルにはまだ 1 件もありません`
				: `「${name}」という画像のテンプレートはありません。このチャンネルにあるのは ${names.map((each) => `「${each}」`).join("")} です`,
	},
	en: {
		saved: (name, summary) =>
			`Saved the image template "${name}" (${summary}). Ask in this channel to "draw … with the ${name} template"`,
		updated: (name, summary) =>
			`Changed the image template "${name}" (${summary})`,
		deleted: (name, summary) =>
			`Deleted the image template "${name}" (${summary})`,
		listed: (count) =>
			`This channel has ${count} image ${count === 1 ? "template" : "templates"}`,
		listLine: (name, summary) => `- **${name}**: ${summary}`,
		none: "This channel has no image templates yet",
		separator: ", ",
		unknownOperation: (given, operations) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
		nameMissing: "The template has no name",
		nameTooLong: (max) => `Keep the template's name within ${max} characters`,
		descriptionTooLong: (max) =>
			`Keep the template's description within ${max} characters`,
		purposeOfOtherUse: (purpose) =>
			`The purpose ${purpose} is not available for this kind of image`,
		empty:
			"The template has nothing to keep. It needs a use, a purpose, a description such as the art style, or a shape",
		nothingToChange: "Nothing to change in the template was given",
		exists: (name) =>
			`There is already an image template called "${name}". Change it, or choose another name`,
		notFound: (name, names) =>
			names.length === 0
				? `There is no image template called "${name}". This channel has none yet`
				: `There is no image template called "${name}". This channel has ${names.map((each) => `"${each}"`).join(", ")}`,
	},
});
