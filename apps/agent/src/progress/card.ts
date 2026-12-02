import { Actions, Button, Card, type CardElement, CardText } from "chat";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type { HandoverRecord } from "../types";
import { issueUrl } from "./messages";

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
 * Links are bare URLs, which Slack turns into links inside a card's text.
 *
 * @param locale The thread's language, which the card's own words are in.
 */
export function handoverCard(
	handover: HandoverRecord,
	locale: Locale = DEFAULT_LOCALE,
): CardElement {
	const parent = `#${handover.parentIssueNumber} ${issueUrl(handover.repo, handover.parentIssueNumber)}`;
	const manual =
		handover.manualIssueNumber === null
			? null
			: `#${handover.manualIssueNumber} ${issueUrl(handover.repo, handover.manualIssueNumber)}`;
	if (handover.status === "completed") {
		const text =
			handover.completedBy === null
				? `✅ ${handover.requestedBy === null ? "" : `${mention(handover.requestedBy)} `}親 Issue ${parent} が閉じ、この依頼は完了しました`
				: manual === null
					? `✅ 完了にしました（${mention(handover.completedBy)}）。親 Issue ${parent} を閉じました`
					: `✅ 完了にしました（${mention(handover.completedBy)}）。manual Issue ${manual} と親 Issue ${parent} を閉じました`;
		return Card({
			title: "依頼が完了しました",
			children: [CardText(text)],
		}) as CardElement;
	}
	const to =
		handover.requestedBy === null ? "" : `${mention(handover.requestedBy)} `;
	const lead =
		manual === null
			? `${to}子 Issue がすべて閉じました。「完了にする」を押すと親 Issue ${parent} を閉じます`
			: `${to}manual 以外の子 Issue がすべて閉じました。残りはあなたの作業です: ${manual}\n終わったら「完了にする」を押してください。manual Issue と親 Issue ${parent} を閉じます`;
	if (handover.status === "closing") {
		return Card({
			title: "実装が終わりました",
			children: [CardText(lead), CardText("Issue を閉じています…")],
		}) as CardElement;
	}
	const payload: HandoverActionPayload = { handover: handover.id };
	return Card({
		title: "実装が終わりました",
		children: [
			CardText(lead),
			Actions([
				Button({
					id: HANDOVER_ACTION_ID,
					label: "完了にする",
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
