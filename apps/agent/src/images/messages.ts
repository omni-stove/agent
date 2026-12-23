import { dictionary } from "../i18n/locale";
import type { ReferenceRole } from "./references";
import type { ImageAspect, ImageUse } from "./uses";

/** The words of image requests: the names of uses and shapes, and what cards, modals and replies say. */
interface ImageWords {
	uses: Record<ImageUse, string>;
	aspects: Record<ImageAspect, string>;
	/** What an order without a use is called. */
	image: string;
	card: {
		drawing: (label: string) => string;
		drawn: (label: string) => string;
		failed: (label: string) => string;
		/** The body of a card whose details are complete. */
		redraw: string;
		/** The button under a drawn image that draws it again from the same prompt. */
		redrawSame: string;
		fillIn: string;
	};
	modal: {
		title: (use: string | null) => string;
		submit: string;
		description: string;
		descriptionPlaceholder: string;
		/** `hidden` is how many templates the select has no room for. */
		template: (hidden: number) => string;
		noTemplate: string;
		/** The template `name`, which is the channel's default. */
		defaultTemplate: (name: string) => string;
		/** Stands in for {@link description}'s placeholder while templates are offered. */
		descriptionWithTemplate: string;
		aspect: string;
		autoAspect: string;
		autoAspectWithTemplate: string;
		/** The label of a listed image's role; `caption` is what was drawn, `null` for one a user posted. */
		reference: (name: string, caption: string | null) => string;
		roles: Record<ReferenceRole, string>;
		unused: string;
		upload: string;
		uploadHint: string;
		uploadRole: string;
		/** The button that opens {@link ImageWords.newTemplate}. */
		newTemplate: string;
	};
	/** The modal that saves an image template. */
	newTemplate: {
		title: string;
		name: string;
		namePlaceholder: string;
		description: string;
		descriptionPlaceholder: string;
		use: string;
		aspect: string;
		/** Leaves the use or the shape to each image. */
		open: string;
		submit: string;
		/** Goes back to the form the modal was opened from. */
		back: string;
		close: string;
		/** The title of the modal when it edits a saved template, whose name it shows and keeps. */
		editTitle: string;
		editSubmit: string;
	};
	/** The modal that lists the templates and picks one to edit or delete, or a new one to save. */
	templateList: {
		title: string;
		pick: string;
		/** The option that saves a new template rather than editing one. */
		create: string;
		/** The select of what to do with the template picked, and its options. */
		operation: string;
		edit: string;
		delete: string;
		/** Why deleting was refused: no template was picked. */
		pickToDelete: string;
		submit: string;
		close: string;
		/** Why a template whose description the form has no room for cannot be edited in it. */
		tooLong: (name: string) => string;
	};
	/** The modal that asks before a template is deleted. */
	deleteTemplate: {
		title: string;
		/** What is deleted, `summary` being what the template fixes, and what deleting it does to the channels' defaults. */
		confirm: (name: string, summary: string) => string;
		submit: string;
		close: string;
	};
	/** The modal that shows the prompt before it is drawn. */
	/** The part of the details modal that writes the prompt from what is entered and the template picked. */
	suggest: {
		button: string;
		/** The button once a prompt is shown. */
		again: string;
		writing: string;
		failed: string;
		/** Why no prompt is written: no template with a description is picked. */
		noTemplate: string;
		prompt: string;
		/** The label of the inputs a long prompt goes on in. */
		promptContinued: string;
		/** Says that the prompt is drawn as it is. */
		promptHint: string;
	};
	refusals: {
		notFound: string;
		alreadyChosen: string;
		notRequester: string;
		notRequesterRedraw: string;
		noDescription: string;
		/** Files were added in the form without saying how to use them. */
		noUploadRole: string;
		stillDrawing: (minutes: number) => string;
		cannotRedraw: string;
		/** The platform has no modal to fill in the details in. */
		noModal: string;
		/** Opening the form failed; `code` is the platform's. */
		modalFailed: (code: string) => string;
		/** The form opened, without its file input; `code` is the platform's. */
		uploadUnavailable: (code: string) => string;
		/** The modal's shape is not one of {@link ImageAspect}. */
		unknownAspect: string;
	};
	/** `use` is `null` when no use can be drawn at all. */
	noModel: (use: string | null) => string;
	/** Why the order `label` (`orderLabel`), whose details are complete, cannot be drawn. */
	noModelFor: (label: string) => string;
	/** On the card of a request with `count` reference images. */
	referenceCount: (count: number) => string;
	references: {
		/** The model drawing the order `label` takes no reference images. */
		unsupported: (label: string) => string;
		tooMany: (label: string, max: number) => string;
		/** The model takes them only to edit or to follow the composition. */
		repaintOnly: (label: string) => string;
		/** Number `image` of the thread's images does not exist. */
		notFound: (image: number) => string;
		/** The file `name` added in the form cannot be a reference. */
		unsupportedFile: (name: string) => string;
	};
	refused: (label: string) => string;
	failed: (label: string) => string;
}

// English labels are capitalized for buttons and selects; inside a sentence they are common nouns.
function noun(label: string): string {
	return label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * The words of image requests in each locale.
 *
 * @example
 *   imageWords(locale).card.drawing(orderLabel(request, locale));
 */
export const imageWords = dictionary<ImageWords>({
	ja: {
		uses: {
			character: "キャラクター",
			background: "背景",
			item: "アイテム",
			general: "イラスト",
		},
		aspects: { square: "正方形", portrait: "縦長", landscape: "横長" },
		image: "画像",
		card: {
			drawing: (label) => `${label}を描いています`,
			drawn: (label) => `${label}を描きました`,
			failed: (label) => `${label}を描けませんでした`,
			redraw: "描き直す",
			redrawSame: "同じプロンプトで描き直す",
			fillIn: "画像の詳細を入力",
		},
		modal: {
			title: (use) => (use === null ? "画像" : `${use}の画像`),
			submit: "描く",
			description: "何を描くか",
			descriptionPlaceholder:
				"例: 銀髪の騎士。青いマントで、落ち着いた表情。水彩風",
			template: (hidden) =>
				hidden === 0
					? "テンプレート"
					: `テンプレート（ほか ${hidden} 件は名前を挙げて頼めます）`,
			noTemplate: "使わない",
			defaultTemplate: (name) => `${name}（このチャンネルのデフォルト）`,
			descriptionWithTemplate:
				"例: 銀髪の女騎士。テンプレートの [ ] の空欄は、書いた内容に合わせて埋めます",
			aspect: "形",
			autoAspect: "おまかせ",
			autoAspectWithTemplate: "おまかせ（テンプレートに合わせる）",
			reference: (name, caption) =>
				`参照画像: ${name}${caption === null ? "" : `（${caption}）`}`,
			roles: {
				edit: "この画像を修正する",
				subject: "同じ被写体を描く",
				composition: "構図を使う",
			},
			unused: "使わない",
			upload: "参照画像を追加",
			uploadHint:
				"PNG・JPEG・WebP。追加した画像は、このスレッドの他の人も後から参照できます",
			uploadRole: "追加した画像の使い方",
			newTemplate: "テンプレートを登録",
		},
		newTemplate: {
			title: "画像テンプレートの登録",
			name: "名前",
			namePlaceholder: "例: バナー",
			description: "画風などの説明",
			descriptionPlaceholder:
				"例: フラットなイラスト。[背景色] の背景の中央に [主役]。[ ] の空欄は、描くたびに内容に合わせて埋めます",
			use: "用途",
			aspect: "形",
			open: "決めない",
			submit: "登録",
			back: "戻る",
			close: "やめる",
			editTitle: "画像テンプレートの編集",
			editSubmit: "保存",
		},
		templateList: {
			title: "画像テンプレート",
			pick: "テンプレート",
			create: "新しく登録する",
			operation: "操作",
			edit: "編集する",
			delete: "削除する",
			pickToDelete: "削除するテンプレートを選んでください",
			submit: "次へ",
			close: "閉じる",
			tooLong: (name) =>
				`「${name}」は説明が長く、この画面では編集できません。「${name}の説明を〇〇に変えて」と頼んでください`,
		},
		deleteTemplate: {
			title: "画像テンプレートの削除",
			confirm: (name, summary) =>
				`画像のテンプレート「${name}」を削除します（${summary}）。どのチャンネルでも使えなくなり、デフォルトにしているチャンネルはデフォルトなしになります`,
			submit: "削除する",
			close: "やめる",
		},
		suggest: {
			button: "プロンプトを作る",
			again: "プロンプトを作り直す",
			writing:
				"入力した内容とテンプレートから、プロンプトを作っています。できるとこの画面に出ます",
			failed: "プロンプトを作れませんでした。もう一度押してください",
			noTemplate:
				"プロンプトを作るには、説明のあるテンプレートを選んでください",
			prompt: "プロンプト",
			promptContinued: "プロンプト（続き）",
			promptHint:
				"このプロンプトのまま描きます。内容やテンプレートを変えたら作り直してください。空にすると描くときに作ります",
		},
		refusals: {
			notFound: "この画像の依頼は見つかりません",
			alreadyChosen: "この画像の内容はもう決まっています",
			notRequester: "内容を決められるのは画像を頼んだ人だけです",
			notRequesterRedraw: "描き直せるのは画像を頼んだ人だけです",
			noDescription: "何を描くかを入力してください",
			noUploadRole: "追加した画像の使い方を選んでください",
			stillDrawing: (minutes) =>
				`まだ描いています。${minutes}分たっても終わらなければ描き直せます`,
			cannotRedraw: "この画像は描き直せません",
			noModal: "このチャットでは内容を決める画面を開けません",
			modalFailed: (code) =>
				`内容を決める画面を開けませんでした（${code}）。もう一度押してください`,
			uploadUnavailable: (code) =>
				`画像を追加する欄を出せませんでした（${code}）。参照する画像はスレッドに投稿してください`,
			unknownAspect: "選べない形です",
		},
		noModel: (use) =>
			`${use === null ? "" : `${use}の`}画像を描くモデルが設定されていません。管理者に IMAGE_MODELS の設定を頼んでください`,
		noModelFor: (label) =>
			`${label}を描くモデルが設定されていません。管理者に IMAGE_MODELS の設定を頼んでください`,
		referenceCount: (count) => `参照画像 ${count} 枚`,
		references: {
			unsupported: (label) =>
				`${label}を描くモデルは参照画像を使えません。管理者に IMAGE_MODELS で参照画像用のモデル（<用途>+ref）の設定を頼んでください`,
			tooMany: (label, max) =>
				`${label}を描くモデルが使える参照画像は ${max} 枚までです`,
			repaintOnly: (label) =>
				`${label}を描くモデルは、参照画像の修正と構図の参照にしか使えません。管理者に IMAGE_MODELS で参照画像用のモデル（<用途>+ref）の設定を頼んでください`,
			notFound: (image) =>
				`${image} 番の画像はこのスレッドにありません。参照する画像をもう一度投稿してください`,
			unsupportedFile: (name) =>
				`${name} は参照画像に使えません。PNG・JPEG・WebP の画像を選んでください`,
		},
		refused: (label) =>
			`${label}の生成を画像生成サービスに断られました。内容を変えて頼んでください`,
		failed: (label) =>
			`${label}を生成できませんでした。しばらくしてからやり直してください`,
	},
	en: {
		uses: {
			character: "Character",
			background: "Background",
			item: "Item",
			general: "Illustration",
		},
		aspects: { square: "Square", portrait: "Portrait", landscape: "Landscape" },
		image: "Image",
		card: {
			drawing: (label) => `Drawing the ${noun(label)}`,
			drawn: (label) => `Drew the ${noun(label)}`,
			failed: (label) => `Could not draw the ${noun(label)}`,
			redraw: "Redraw",
			redrawSame: "Redraw with the same prompt",
			fillIn: "Enter image details",
		},
		modal: {
			title: (use) => (use === null ? "Image" : `${use} image`),
			submit: "Draw",
			description: "What to draw",
			descriptionPlaceholder:
				"e.g. A silver-haired knight in a blue cloak, with a calm expression, in watercolor",
			template: (hidden) =>
				hidden === 0
					? "Template"
					: `Template (ask for the ${hidden} not listed by name)`,
			noTemplate: "None",
			defaultTemplate: (name) => `${name} (channel default)`,
			descriptionWithTemplate:
				"e.g. A silver-haired knight. The template's [blanks] are filled to fit what you write",
			aspect: "Shape",
			autoAspect: "Auto",
			autoAspectWithTemplate: "Auto (fit the template)",
			reference: (name, caption) =>
				`Reference image: ${name}${caption === null ? "" : ` (${caption})`}`,
			roles: {
				edit: "Edit this image",
				subject: "Draw the same subject",
				composition: "Use its composition",
			},
			unused: "Don't use",
			upload: "Add reference images",
			uploadHint:
				"PNG, JPEG or WebP. Others in this thread can refer to the images you add later",
			uploadRole: "How to use the added images",
			newTemplate: "Save a new template",
		},
		newTemplate: {
			title: "New image template",
			name: "Name",
			namePlaceholder: "e.g. Banner",
			description: "Art style and other details",
			descriptionPlaceholder:
				"e.g. Flat illustration, [main subject] centered on a [color] background. [Blanks] are filled to fit each image",
			use: "Use",
			aspect: "Shape",
			open: "Leave open",
			submit: "Save",
			back: "Back",
			close: "Cancel",
			editTitle: "Edit image template",
			editSubmit: "Save",
		},
		templateList: {
			title: "Image templates",
			pick: "Template",
			create: "Save a new one",
			operation: "Action",
			edit: "Edit",
			delete: "Delete",
			pickToDelete: "Pick the template to delete",
			submit: "Next",
			close: "Close",
			tooLong: (name) =>
				`The description of "${name}" is too long to edit here. Ask to "change the description of ${name} to …" instead`,
		},
		deleteTemplate: {
			title: "Delete image template",
			confirm: (name, summary) =>
				`The image template "${name}" will be deleted (${summary}). No channel can use it any more, and channels that have it as their default are left without one`,
			submit: "Delete",
			close: "Cancel",
		},
		suggest: {
			button: "Write the prompt",
			again: "Write the prompt again",
			writing:
				"Writing the prompt from what you entered and the template. It will appear here",
			failed: "Could not write the prompt. Please press the button again",
			noTemplate:
				"Pick a template with a description to have the prompt written",
			prompt: "Prompt",
			promptContinued: "Prompt (continued)",
			promptHint:
				"This draws with the prompt as it is. Write it again after changing the details or the template. Left empty, it is written when drawing",
		},
		refusals: {
			notFound: "This image request could not be found",
			alreadyChosen: "The details of this image are already decided",
			notRequester:
				"Only the person who asked for the image can fill in its details",
			notRequesterRedraw:
				"Only the person who asked for the image can redraw it",
			noDescription: "Enter what to draw",
			noUploadRole: "Choose how to use the added images",
			stillDrawing: (minutes) =>
				`Still drawing. If it has not finished in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, you can redraw it`,
			cannotRedraw: "This image cannot be redrawn",
			noModal: "This chat can't open the form to fill in the details",
			modalFailed: (code) =>
				`Could not open the form (${code}). Press the button again`,
			uploadUnavailable: (code) =>
				`Could not show the field to add images (${code}). Post the images to refer to in the thread`,
			unknownAspect: "That shape can't be chosen",
		},
		noModel: (use) =>
			`No model is set up to draw ${use === null ? "images" : `${noun(use)} images`}. Ask an admin to set IMAGE_MODELS`,
		noModelFor: (label) =>
			`No model is set up to draw the ${noun(label)}. Ask an admin to set IMAGE_MODELS`,
		referenceCount: (count) =>
			`${count} reference ${count === 1 ? "image" : "images"}`,
		references: {
			unsupported: (label) =>
				`The model that draws the ${noun(label)} can't use reference images. Ask an admin to set a model for them (<use>+ref) in IMAGE_MODELS`,
			tooMany: (label, max) =>
				`The model that draws the ${noun(label)} can use up to ${max} reference ${max === 1 ? "image" : "images"}`,
			repaintOnly: (label) =>
				`The model that draws the ${noun(label)} can use a reference image only to edit it or to follow its composition. Ask an admin to set a model for reference images (<use>+ref) in IMAGE_MODELS`,
			notFound: (image) =>
				`This thread has no image ${image}. Post the image to refer to again`,
			unsupportedFile: (name) =>
				`${name} can't be used as a reference image. Choose a PNG, JPEG or WebP image`,
		},
		refused: (label) =>
			`The image service refused to generate the ${noun(label)}. Change what to draw and ask again`,
		failed: (label) =>
			`Could not generate the ${noun(label)}. Try again in a little while`,
	},
});
