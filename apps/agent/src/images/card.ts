import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Modal,
	type ModalElement,
	Select,
	SelectOption,
	TextInput,
} from "chat";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type { Platform } from "../types";
import { orderLabel } from "./draw";
import {
	IMAGE_ASPECTS,
	IMAGE_USES,
	type ImageAspect,
	type ImageUse,
	targetsOf,
} from "./purposes";
import type { ImageRequestRecord } from "./store";

/**
 * Every action ID on an image request's card starts with this, so the action handler can tell its buttons apart
 * from the other cards'.
 */
export const IMAGE_ACTION_PREFIX = "image:";

/** The callback ID of the modal in which the requester fills in an image request. */
export const IMAGE_PURPOSE_MODAL = "image_purpose";

/** The ID of the modal's select of purposes; its value is one of `targetsOf`. */
export const PURPOSE_FIELD = "purpose";

/** The ID of the modal's input of what to draw. */
export const DESCRIPTION_FIELD = "description";

/** The ID of the modal's select of shapes; read its value with {@link parseAspectField}. */
export const ASPECT_FIELD = "aspect";

// The limit of a Slack text input, which also rejects a longer initial value.
const DESCRIPTION_MAX_LENGTH = 3000;

const AUTO_ASPECT = "auto";

const ASPECT_LABELS: Record<ImageAspect, string> = {
	square: "正方形",
	portrait: "縦長",
	landscape: "横長",
};

/**
 * What an image card's button asks for, carried in the button's value as JSON: `open` the modal to fill
 * in request `requestId`, `choose` the choice `purpose` of `targetsOf` directly (where the platform has no modal),
 * or `retry` drawing it with the details it has.
 */
export type ImageActionPayload =
	| { kind: "open"; requestId: number }
	| { kind: "retry"; requestId: number }
	| { kind: "choose"; requestId: number; purpose: string };

/**
 * Builds the card of an image request, and the card that replaces it as the request moves on.
 *
 * While awaiting its details, the card asks the requester for them: with 「内容を決める」, which opens
 * {@link purposeModal}, where `modal` is true, else with a button per purpose of `uses`. Once complete, it says the
 * image is being drawn, was posted, or could not be drawn, and unless it was posted offers 「描き直す」, which
 * `ImageRequestStore.retry` takes when the drawing failed or stalled.
 *
 * Button action IDs start with {@link IMAGE_ACTION_PREFIX}; the value is an {@link ImageActionPayload} (read it
 * with {@link parseImageAction}).
 *
 * @param locale The thread's language, which the card's own words are in.
 */
export function imageRequestCard(
	request: ImageRequestRecord,
	options: { modal: boolean; uses: readonly ImageUse[] },
	locale: Locale = DEFAULT_LOCALE,
): CardElement {
	const use = request.use === null ? null : IMAGE_USES[request.use].label;
	if (request.status !== "awaiting_details") {
		const label = orderLabel(request, locale);
		const title = {
			drawing: `${label}を描いています`,
			drawn: `${label}を描きました`,
			failed: `${label}を描けませんでした`,
		}[request.status];
		// Card() is typed as the general ChatElement, but what it builds is always a card.
		return Card({
			title,
			children: [
				CardText(`${use ?? ""}の画像`),
				// A drawing the Worker died in cannot redraw its card, so the button is there before it is known to be needed.
				...(request.status === "drawn"
					? []
					: [
							Actions([
								Button({
									id: `${IMAGE_ACTION_PREFIX}retry`,
									label: "描き直す",
									value: JSON.stringify({
										kind: "retry",
										requestId: request.id,
									}),
								}),
							]),
						]),
			],
		}) as CardElement;
	}
	const actions = options.modal
		? [
				Actions([
					Button({
						id: `${IMAGE_ACTION_PREFIX}open`,
						label: "内容を決める",
						style: "primary",
						value: JSON.stringify({ kind: "open", requestId: request.id }),
					}),
				]),
			]
		: options.uses.map((each) =>
				Actions(
					choices([each], request.use === null).map(({ value, label }) =>
						Button({
							id: `${IMAGE_ACTION_PREFIX}choose:${value}`,
							label,
							value: JSON.stringify({
								kind: "choose",
								requestId: request.id,
								purpose: value,
							}),
						}),
					),
				),
			);
	return Card({
		title: use === null ? "どんな画像を描きますか" : `${use}の画像を描きます`,
		children: [
			CardText(
				options.modal
					? `${mention(request.requestedBy)} 足りない内容を決めると描きます`
					: `${mention(request.requestedBy)} 目的を選ぶと、その目的に合った構図で描きます`,
			),
			...actions,
		],
	}) as CardElement;
}

/** The choices of `uses`, each labelled with its use too when `named`. */
function choices(
	uses: readonly ImageUse[],
	named: boolean,
): { value: string; label: string }[] {
	return targetsOf(uses).map(({ value, label, target }) => ({
		value,
		label:
			named && target.purpose !== null
				? `${IMAGE_USES[target.use].label}・${label}`
				: label,
	}));
}

/** Whether `platform` opens modals; the Chat SDK's Discord adapter has none. */
export function opensModals(platform: Platform): boolean {
	return platform !== "discord";
}

/**
 * Builds the modal in which the requester fills in `request`: the purpose, what to draw and the shape, each
 * starting as what the thread said, and the shape otherwise as the purpose's own. Its private metadata carries the
 * thread and the request, for the submit handler to find them.
 *
 * @param uses The uses to choose from: the request's own, or every use that can be drawn while it has none.
 * @param locale The thread's language, which the modal's own words are in.
 */
export function purposeModal(
	request: ImageRequestRecord,
	threadId: string,
	uses: readonly ImageUse[],
	locale: Locale = DEFAULT_LOCALE,
): ModalElement {
	const options = choices(uses, request.use === null);
	const initial =
		request.purpose ?? (options.length === 1 ? options[0]?.value : undefined);
	return Modal({
		callbackId: IMAGE_PURPOSE_MODAL,
		title:
			request.use === null ? "画像" : `${IMAGE_USES[request.use].label}の画像`,
		submitLabel: "描く",
		privateMetadata: JSON.stringify({ threadId, requestId: request.id }),
		children: [
			Select({
				id: PURPOSE_FIELD,
				label: "目的",
				...(initial === undefined ? {} : { initialOption: initial }),
				options: options.map((option) => SelectOption(option)),
			}),
			TextInput({
				id: DESCRIPTION_FIELD,
				label: "何を描くか",
				multiline: true,
				maxLength: DESCRIPTION_MAX_LENGTH,
				placeholder: "例: 銀髪の騎士。青いマントで、落ち着いた表情",
				...(request.description === null
					? {}
					: {
							initialValue: request.description.slice(
								0,
								DESCRIPTION_MAX_LENGTH,
							),
						}),
			}),
			Select({
				id: ASPECT_FIELD,
				label: "形",
				initialOption: request.aspect ?? AUTO_ASPECT,
				options: [
					SelectOption({
						label: "おまかせ（目的に合わせる）",
						value: AUTO_ASPECT,
					}),
					...IMAGE_ASPECTS.map((aspect) =>
						SelectOption({ label: ASPECT_LABELS[aspect], value: aspect }),
					),
				],
			}),
		],
	});
}

/**
 * Reads the value of {@link ASPECT_FIELD} in a submitted {@link purposeModal}.
 *
 * @returns The shape picked, or `null` for the purpose's own; `undefined` when the value is neither.
 */
export function parseAspectField(
	value: string,
): ImageAspect | null | undefined {
	return value === AUTO_ASPECT
		? null
		: IMAGE_ASPECTS.find((aspect) => aspect === value);
}

/**
 * Reads the payload of an image card's button.
 *
 * @returns `null` if the action is not an image card's button or its value does not parse.
 */
export function parseImageAction(
	actionId: string,
	value: string | undefined,
): ImageActionPayload | null {
	if (!actionId.startsWith(IMAGE_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	const parsed = parseJson(value);
	if (parsed === null || typeof parsed.requestId !== "number") {
		return null;
	}
	if (parsed.kind === "open" || parsed.kind === "retry") {
		return { kind: parsed.kind, requestId: parsed.requestId };
	}
	if (parsed.kind === "choose" && typeof parsed.purpose === "string") {
		return {
			kind: "choose",
			requestId: parsed.requestId,
			purpose: parsed.purpose,
		};
	}
	return null;
}

/**
 * Reads the private metadata of {@link purposeModal}.
 *
 * @returns `null` if it does not parse.
 */
export function parsePurposeModalMetadata(
	metadata: string | undefined,
): { threadId: string; requestId: number } | null {
	const parsed = metadata === undefined ? null : parseJson(metadata);
	if (
		parsed === null ||
		typeof parsed.threadId !== "string" ||
		typeof parsed.requestId !== "number"
	) {
		return null;
	}
	return { threadId: parsed.threadId, requestId: parsed.requestId };
}

function parseJson(value: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(value);
		return typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}
