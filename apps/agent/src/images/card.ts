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
import type { Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type { Platform } from "../types";
import { orderLabel } from "./draw";
import { imageWords } from "./messages";
import {
	IMAGE_ASPECTS,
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
	locale: Locale,
): CardElement {
	const words = imageWords(locale);
	const use = request.use === null ? null : words.uses[request.use];
	if (request.status !== "awaiting_details") {
		const label = orderLabel(request, locale);
		// Card() is typed as the general ChatElement, but what it builds is always a card.
		return Card({
			title: words.card[request.status](label),
			children: [
				CardText(words.card.imageOf(use)),
				// A drawing the Worker died in cannot redraw its card, so the button is there before it is known to be needed.
				...(request.status === "drawn"
					? []
					: [
							Actions([
								Button({
									id: `${IMAGE_ACTION_PREFIX}retry`,
									label: words.card.redraw,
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
						label: words.card.fillIn,
						style: "primary",
						value: JSON.stringify({ kind: "open", requestId: request.id }),
					}),
				]),
			]
		: options.uses.map((each) =>
				Actions(
					choices([each], request.use === null, locale).map(
						({ value, label }) =>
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
		title: use === null ? words.card.askUse : words.card.willDraw(use),
		children: [
			CardText(
				options.modal
					? words.card.fillInPrompt(mention(request.requestedBy))
					: words.card.choosePrompt(mention(request.requestedBy)),
			),
			...(request.references.length === 0
				? []
				: [
						CardText(
							imageWords(locale).referenceCount(request.references.length),
						),
					]),
			...actions,
		],
	}) as CardElement;
}

/** The choices of `uses` in `locale`, each labelled with its use too when `named`. */
function choices(
	uses: readonly ImageUse[],
	named: boolean,
	locale: Locale,
): { value: string; label: string }[] {
	const words = imageWords(locale);
	return targetsOf(uses, locale).map(({ value, label, target }) => ({
		value,
		label:
			named && target.purpose !== null
				? words.useAndPurpose(words.uses[target.use], label)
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
	locale: Locale,
): ModalElement {
	const words = imageWords(locale);
	const options = choices(uses, request.use === null, locale);
	const initial =
		request.purpose ?? (options.length === 1 ? options[0]?.value : undefined);
	return Modal({
		callbackId: IMAGE_PURPOSE_MODAL,
		title: words.modal.title(
			request.use === null ? null : words.uses[request.use],
		),
		submitLabel: words.modal.submit,
		privateMetadata: JSON.stringify({ threadId, requestId: request.id }),
		children: [
			Select({
				id: PURPOSE_FIELD,
				label: words.modal.purpose,
				...(initial === undefined ? {} : { initialOption: initial }),
				options: options.map((option) => SelectOption(option)),
			}),
			TextInput({
				id: DESCRIPTION_FIELD,
				label: words.modal.description,
				multiline: true,
				maxLength: DESCRIPTION_MAX_LENGTH,
				placeholder: words.modal.descriptionPlaceholder,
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
				label: words.modal.aspect,
				initialOption: request.aspect ?? AUTO_ASPECT,
				options: [
					SelectOption({
						label: words.modal.autoAspect,
						value: AUTO_ASPECT,
					}),
					...IMAGE_ASPECTS.map((aspect) =>
						SelectOption({ label: words.aspects[aspect], value: aspect }),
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
