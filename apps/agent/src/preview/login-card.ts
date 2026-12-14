import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Modal,
	type ModalElement,
	TextInput,
} from "chat";
import type { Locale } from "../i18n/locale";
import { previewLoginWords } from "./login-messages";
import type { PreviewLoginDraft } from "./logins";

/** The callback ID of the modal in which an admin types a preview sign-in's values. */
export const PREVIEW_LOGIN_MODAL = "preview_login";

/** The action ID of the card's button that opens {@link previewLoginModal}; its value is the draft's ID. */
export const PREVIEW_LOGIN_OPEN_ACTION = "preview_login:open";

const FIELD_PREFIX = "field_";
// The stricter of each limit across the platforms: Discord's label of 45 characters and Slack's text input of 3000.
const LABEL_MAX_LENGTH = 45;
const VALUE_MAX_LENGTH = 3000;

/** Builds the card `preview_login` posts for `set`: what the sign-in will fill in, and the button to type the values. */
export function previewLoginCard(
	draft: PreviewLoginDraft,
	locale: Locale,
): CardElement {
	const words = previewLoginWords(locale);
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({
		title: words.cardTitle(draft.repo),
		children: [
			CardText(words.cardBody(draft)),
			Actions([
				Button({
					id: PREVIEW_LOGIN_OPEN_ACTION,
					label: words.fillIn,
					style: "primary",
					value: draft.id,
				}),
			]),
		],
	}) as CardElement;
}

/**
 * Builds the modal in which an admin types the value of each of the draft's fields, labelled by its selector.
 *
 * @param threadId The thread of the card, told when the values are saved.
 */
export function previewLoginModal(
	draft: PreviewLoginDraft,
	threadId: string,
	locale: Locale,
): ModalElement {
	const words = previewLoginWords(locale);
	return Modal({
		callbackId: PREVIEW_LOGIN_MODAL,
		title: words.modalTitle,
		submitLabel: words.modalSubmit,
		privateMetadata: JSON.stringify({ threadId, draftId: draft.id }),
		children: draft.selectors.map((selector, index) =>
			TextInput({
				id: `${FIELD_PREFIX}${index}`,
				label: selector.slice(0, LABEL_MAX_LENGTH),
				maxLength: VALUE_MAX_LENGTH,
			}),
		),
	});
}

/**
 * Reads the press of {@link previewLoginCard}'s button.
 *
 * @returns The draft's ID, or `null` if the action is not that button.
 */
export function parsePreviewLoginAction(
	actionId: string,
	value: string | undefined,
): string | null {
	return actionId === PREVIEW_LOGIN_OPEN_ACTION &&
		value !== undefined &&
		value !== ""
		? value
		: null;
}

/**
 * Reads a submitted {@link previewLoginModal}.
 *
 * @returns Its thread, draft and the values in the order of the draft's selectors, or `null` if its metadata does
 *   not parse.
 */
export function parsePreviewLoginSubmit(
	metadata: string | undefined,
	values: Record<string, string>,
): { threadId: string; draftId: string; values: string[] } | null {
	let parsed: unknown;
	try {
		parsed = metadata === undefined ? null : JSON.parse(metadata);
	} catch {
		return null;
	}
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("threadId" in parsed) ||
		!("draftId" in parsed) ||
		typeof parsed.threadId !== "string" ||
		typeof parsed.draftId !== "string"
	) {
		return null;
	}
	const typed: string[] = [];
	for (let index = 0; `${FIELD_PREFIX}${index}` in values; index++) {
		typed.push(values[`${FIELD_PREFIX}${index}`] ?? "");
	}
	return { threadId: parsed.threadId, draftId: parsed.draftId, values: typed };
}

/** The ID of the modal's first field, where an error that concerns no one field is shown. */
export const FIRST_FIELD = `${FIELD_PREFIX}0`;
