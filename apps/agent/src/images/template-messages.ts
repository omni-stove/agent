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
			`画像のテンプレート「${name}」を保存しました（${summary}）。どのチャンネルでも、画像の詳細を入力する画面で選ぶか、「${name}のテンプレートで〇〇を描いて」と頼めます`,
		updated: (name: string, summary: string) =>
			`画像のテンプレート「${name}」を変更しました（${summary}）`,
		deleted: (name: string, summary: string) =>
			`画像のテンプレート「${name}」を削除しました（${summary}）`,
		listed: (count: number) => `画像のテンプレートは ${count} 件です`,
		listLine: (name: string, summary: string, isDefault: boolean) =>
			`- **${name}**${isDefault ? "（このチャンネルのデフォルト）" : ""}: ${summary}`,
		defaultSet: (name: string, summary: string) =>
			`このチャンネルで描く画像のデフォルトを、テンプレート「${name}」にしました（${summary}）`,
		defaultCleared:
			"このチャンネルの画像のテンプレートのデフォルトを外しました",
		noDefault:
			"このチャンネルに画像のテンプレートのデフォルトは設定されていません",
		none: "画像のテンプレートはまだありません",
		separator: "・",
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
		nameMissing: "テンプレートの名前がありません",
		descriptionMissing: "画風などの説明を入力してください",
		turnedOff: "このチャンネルでは画像の機能が止められています",
		formFailed: (code: string) =>
			`登録のフォームを開けませんでした（${code}）。もう一度お願いします`,
		nameTooLong: (max: number) =>
			`テンプレートの名前は ${max} 文字以内にしてください`,
		descriptionTooLong: (max: number) =>
			`テンプレートの説明は ${max} 文字以内にしてください`,
		empty:
			"テンプレートに残す内容がありません。用途・画風などの説明・形のどれかが要ります",
		nothingToChange: "テンプレートの変える内容がありません",
		exists: (name: string) =>
			`「${name}」という画像のテンプレートはもうあります。変更するか、別の名前にしてください`,
		notFound: (name: string, names: readonly string[]) =>
			names.length === 0
				? `「${name}」という画像のテンプレートはありません。まだ 1 件もありません`
				: `「${name}」という画像のテンプレートはありません。あるのは ${names.map((each) => `「${each}」`).join("")} です`,
	},
	en: {
		saved: (name, summary) =>
			`Saved the image template "${name}" (${summary}). In any channel, pick it in the form for the image details or ask to "draw … with the ${name} template"`,
		updated: (name, summary) =>
			`Changed the image template "${name}" (${summary})`,
		deleted: (name, summary) =>
			`Deleted the image template "${name}" (${summary})`,
		listed: (count) =>
			`There ${count === 1 ? "is" : "are"} ${count} image ${count === 1 ? "template" : "templates"}`,
		listLine: (name, summary, isDefault) =>
			`- **${name}**${isDefault ? " (channel default)" : ""}: ${summary}`,
		defaultSet: (name, summary) =>
			`Images in this channel are now drawn with the template "${name}" by default (${summary})`,
		defaultCleared: "This channel no longer has a default image template",
		noDefault: "This channel has no default image template",
		none: "There are no image templates yet",
		separator: ", ",
		unknownOperation: (given, operations) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
		nameMissing: "The template has no name",
		descriptionMissing: "Enter the art style or other details",
		turnedOff: "Images are turned off in this channel",
		formFailed: (code) =>
			`Could not open the form to save a template (${code}). Please try again`,
		nameTooLong: (max) => `Keep the template's name within ${max} characters`,
		descriptionTooLong: (max) =>
			`Keep the template's description within ${max} characters`,
		empty:
			"The template has nothing to keep. It needs a use, a description such as the art style, or a shape",
		nothingToChange: "Nothing to change in the template was given",
		exists: (name) =>
			`There is already an image template called "${name}". Change it, or choose another name`,
		notFound: (name, names) =>
			names.length === 0
				? `There is no image template called "${name}". There are none yet`
				: `There is no image template called "${name}". There are ${names.map((each) => `"${each}"`).join(", ")}`,
	},
});
