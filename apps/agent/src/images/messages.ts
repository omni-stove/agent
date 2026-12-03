import { dictionary } from "../i18n/locale";
import type { ImageAspect, ImagePurpose, ImageUse } from "./purposes";
import type { ReferenceRole } from "./references";

/** The words of image requests: the names of uses, purposes and shapes, and what cards, modals and replies say. */
interface ImageWords {
	uses: Record<ImageUse, string>;
	purposes: Record<ImagePurpose, string>;
	aspects: Record<ImageAspect, string>;
	/** What an order without a use is called. */
	image: string;
	/** A choice naming its use too, while the request's use is unknown. */
	useAndPurpose: (use: string, purpose: string) => string;
	card: {
		drawing: (label: string) => string;
		drawn: (label: string) => string;
		failed: (label: string) => string;
		/** The body of a card whose details are complete. */
		imageOf: (use: string | null) => string;
		redraw: string;
		fillIn: string;
		askUse: string;
		willDraw: (use: string) => string;
		/** `mention` is the requester's mention, as the platform writes it. */
		fillInPrompt: (mention: string) => string;
		choosePrompt: (mention: string) => string;
	};
	modal: {
		title: (use: string | null) => string;
		submit: string;
		purpose: string;
		description: string;
		descriptionPlaceholder: string;
		aspect: string;
		autoAspect: string;
		/** The label of a listed image's role; `caption` is what was drawn, `null` for one a user posted. */
		reference: (name: string, caption: string | null) => string;
		roles: Record<ReferenceRole, string>;
		unused: string;
		upload: string;
		uploadHint: string;
		uploadRole: string;
	};
	refusals: {
		notFound: string;
		alreadyChosen: string;
		notRequester: string;
		notRequesterRedraw: string;
		purposeOfOtherUse: string;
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

function withArticle(word: string): string {
	return `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;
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
		purposes: {
			standing: "立ち絵",
			turnaround: "三面図",
			expressions: "表情差分",
			icon: "アイコン",
			scenery: "屋外の風景",
			interior: "室内",
			object: "単体",
			object_views: "三面図",
		},
		aspects: { square: "正方形", portrait: "縦長", landscape: "横長" },
		image: "画像",
		useAndPurpose: (use, purpose) => `${use}・${purpose}`,
		card: {
			drawing: (label) => `${label}を描いています`,
			drawn: (label) => `${label}を描きました`,
			failed: (label) => `${label}を描けませんでした`,
			imageOf: (use) => `${use ?? ""}の画像`,
			redraw: "描き直す",
			fillIn: "内容を決める",
			askUse: "どんな画像を描きますか",
			willDraw: (use) => `${use}の画像を描きます`,
			fillInPrompt: (mention) => `${mention} 足りない内容を決めると描きます`,
			choosePrompt: (mention) =>
				`${mention} 目的を選ぶと、その目的に合った構図で描きます`,
		},
		modal: {
			title: (use) => (use === null ? "画像" : `${use}の画像`),
			submit: "描く",
			purpose: "目的",
			description: "何を描くか",
			descriptionPlaceholder:
				"例: 銀髪の騎士。青いマントで、落ち着いた表情。水彩風",
			aspect: "形",
			autoAspect: "おまかせ（目的に合わせる）",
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
		},
		refusals: {
			notFound: "この画像の依頼は見つかりません",
			alreadyChosen: "この画像の内容はもう決まっています",
			notRequester: "内容を決められるのは画像を頼んだ人だけです",
			notRequesterRedraw: "描き直せるのは画像を頼んだ人だけです",
			purposeOfOtherUse: "この用途にはない目的です",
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
		purposes: {
			standing: "Standing art",
			turnaround: "Turnaround sheet",
			expressions: "Expression sheet",
			icon: "Icon",
			scenery: "Outdoor scenery",
			interior: "Interior",
			object: "Single object",
			object_views: "Three-view sheet",
		},
		aspects: { square: "Square", portrait: "Portrait", landscape: "Landscape" },
		image: "Image",
		useAndPurpose: (use, purpose) => `${use}: ${purpose}`,
		card: {
			drawing: (label) => `Drawing the ${noun(label)}`,
			drawn: (label) => `Drew the ${noun(label)}`,
			failed: (label) => `Could not draw the ${noun(label)}`,
			imageOf: (use) => (use === null ? "Image" : `${use} image`),
			redraw: "Redraw",
			fillIn: "Fill in details",
			askUse: "What kind of image should I draw?",
			willDraw: (use) => `I'll draw ${withArticle(noun(use))} image`,
			fillInPrompt: (mention) =>
				`${mention} Fill in what is missing and I'll draw it`,
			choosePrompt: (mention) =>
				`${mention} Pick a purpose and I'll compose the image to suit it`,
		},
		modal: {
			title: (use) => (use === null ? "Image" : `${use} image`),
			submit: "Draw",
			purpose: "Purpose",
			description: "What to draw",
			descriptionPlaceholder:
				"e.g. A silver-haired knight in a blue cloak, with a calm expression, in watercolor",
			aspect: "Shape",
			autoAspect: "Auto (fit the purpose)",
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
		},
		refusals: {
			notFound: "This image request could not be found",
			alreadyChosen: "The details of this image are already decided",
			notRequester:
				"Only the person who asked for the image can fill in its details",
			notRequesterRedraw:
				"Only the person who asked for the image can redraw it",
			purposeOfOtherUse: "That purpose is not available for this kind of image",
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
