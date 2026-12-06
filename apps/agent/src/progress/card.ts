import { Actions, Button, Card, type CardElement, CardText } from "chat";
import { platformOfThread } from "../chat/platforms";
import type { Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type { HandoverRecord } from "../types";
import { issueUrl, progressWords } from "./messages";

/** The action ID of 「完了にする」, so the action handler can tell it apart from other buttons. */
export const HANDOVER_ACTION_ID = "handover:complete";

/** What 「完了にする」 carries in its value as JSON: the handover to complete. */
export interface HandoverActionPayload {
	handover: number;
}

/**
 * Builds the card that hands a request's completion to the user, and that replaces itself once completed.
 *
 * - `offered`: addressed to the request's current requester (when the thread has the request), the manual
 *   issue's link (when there is one) and 「完了にする」, which closes the manual issue and then the parent issue.
 * - `closing`: the same without the button, while the issues are being closed.
 * - `completed`: which issues were closed and who completed it; for a request without children, that its
 *   parent issue closed and the request is done.
 *
 * Issues are written as `#123` linked to their page.
 *
 * @param threadId The thread the card is posted in, whose platform the links are written for.
 * @param locale The thread's language, which the card's own words are in.
 */
export function handoverCard(
	handover: HandoverRecord,
	threadId: string,
	locale: Locale,
): CardElement {
	const words = progressWords(locale);
	const platform = platformOfThread(threadId);
	const issue = (number: number) => {
		const url = issueUrl(handover.repo, number);
		return platform === null
			? `#${number} ${url}`
			: platform.cardLink(`#${number}`, url);
	};
	const parent = issue(handover.parentIssueNumber);
	const manual =
		handover.manualIssueNumber === null
			? null
			: issue(handover.manualIssueNumber);
	const to =
		handover.requestedBy === null ? "" : `${mention(handover.requestedBy)} `;
	if (handover.status === "completed") {
		const text =
			handover.completedBy === null
				? words.parentClosedDone(to, parent)
				: manual === null
					? words.completedParent(mention(handover.completedBy), parent)
					: words.completedManualAndParent(
							mention(handover.completedBy),
							manual,
							parent,
						);
		return Card({
			title: words.completedTitle,
			children: [CardText(text)],
		}) as CardElement;
	}
	const lead =
		manual === null
			? words.childrenClosed(to, parent)
			: words.childrenClosedButManual(to, manual);
	if (handover.status === "closing") {
		return Card({
			title: words.implementedTitle,
			children: [CardText(lead), CardText(words.closingIssues)],
		}) as CardElement;
	}
	const payload: HandoverActionPayload = { handover: handover.id };
	return Card({
		title: words.implementedTitle,
		children: [
			CardText(lead),
			Actions([
				Button({
					id: HANDOVER_ACTION_ID,
					label: words.completeButton,
					value: JSON.stringify(payload),
					style: "primary",
				}),
			]),
		],
	}) as CardElement;
}

/**
 * Reads the payload of 「完了にする」.
 *
 * @returns The payload, or `null` if the action is not 「完了にする」 or its value is malformed (a forged request).
 */
export function parseHandoverAction(
	actionId: string,
	value: string | undefined,
): HandoverActionPayload | null {
	if (actionId !== HANDOVER_ACTION_ID || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const handover = (parsed as Record<string, unknown>).handover;
	return typeof handover === "number" && Number.isSafeInteger(handover)
		? { handover }
		: null;
}
