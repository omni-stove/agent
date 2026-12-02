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
} from "chat";
import { mention } from "../questions/card";
import { orderLabel } from "./draw";
import { IMAGE_USES, purposesOf } from "./purposes";
import type { ImageRequestRecord } from "./store";

/**
 * Every action ID on an image request's card starts with this, so the action handler can tell its buttons apart
 * from the other cards'.
 */
export const IMAGE_ACTION_PREFIX = "image:";

/** The callback ID of the modal in which the requester picks the purpose. */
export const IMAGE_PURPOSE_MODAL = "image_purpose";

/** The ID of the modal's select of purposes; its value is the purpose ID. */
export const PURPOSE_FIELD = "purpose";

/**
 * What an image card's button asks for, carried in the button's value as JSON: `open` the modal to pick the
 * purpose of request `requestId`, or `choose` the purpose `purpose` directly (where the platform has no modal).
 */
export type ImageActionPayload =
	| { kind: "open"; requestId: number }
	| { kind: "choose"; requestId: number; purpose: string };

/**
 * Builds the card of an image request, and the card that replaces it as the request moves on.
 *
 * While awaiting its purpose, the card asks the requester which purpose the image of its use is for: with
 * 「目的を選ぶ」, which opens {@link purposeModal}, where `modal` is true, else with a button per purpose. Once
 * picked, it says the image of that purpose is being drawn, was posted, or could not be drawn.
 *
 * Button action IDs start with {@link IMAGE_ACTION_PREFIX}; the value is an {@link ImageActionPayload} (read it
 * with {@link parseImageAction}).
 */
export function imageRequestCard(
	request: ImageRequestRecord,
	options: { modal: boolean },
): CardElement {
	const use = IMAGE_USES[request.use].label;
	if (request.status !== "awaiting_purpose") {
		const label = orderLabel(request);
		const title = {
			drawing: `${label}を描いています`,
			drawn: `${label}を描きました`,
			failed: `${label}を描けませんでした`,
		}[request.status];
		// Card() is typed as the general ChatElement, but what it builds is always a card.
		return Card({ title, children: [CardText(`${use}の画像`)] }) as CardElement;
	}
	const buttons = options.modal
		? [
				Button({
					id: `${IMAGE_ACTION_PREFIX}open`,
					label: "目的を選ぶ",
					style: "primary",
					value: JSON.stringify({ kind: "open", requestId: request.id }),
				}),
			]
		: Object.entries(purposesOf(request.use)).map(([purpose, spec]) =>
				Button({
					id: `${IMAGE_ACTION_PREFIX}choose:${purpose}`,
					label: spec.label,
					value: JSON.stringify({
						kind: "choose",
						requestId: request.id,
						purpose,
					}),
				}),
			);
	return Card({
		title: `${use}の画像は何に使いますか`,
		children: [
			CardText(
				`${mention(request.requestedBy)} 目的を選ぶと、その目的に合った構図で描きます`,
			),
			Actions(buttons),
		],
	}) as CardElement;
}

/**
 * Builds the modal in which the requester picks the purpose of `request`. Its private metadata carries the
 * thread and the request, for the submit handler to find them.
 */
export function purposeModal(
	request: ImageRequestRecord,
	threadId: string,
): ModalElement {
	return Modal({
		callbackId: IMAGE_PURPOSE_MODAL,
		title: `${IMAGE_USES[request.use].label}の画像`,
		submitLabel: "描く",
		privateMetadata: JSON.stringify({ threadId, requestId: request.id }),
		children: [
			Select({
				id: PURPOSE_FIELD,
				label: "目的",
				options: Object.entries(purposesOf(request.use)).map(
					([purpose, spec]) =>
						SelectOption({ label: spec.label, value: purpose }),
				),
			}),
		],
	});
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
	if (parsed.kind === "open") {
		return { kind: "open", requestId: parsed.requestId };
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
