import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import {
	type HandoverActionPayload,
	handoverCard,
	parseHandoverAction,
} from "./card";
import type { HandoverOutcome } from "./desk";

/** Completes a handover: `ThreadAgent`'s forward to `ProgressDesk.press` of the event's thread. */
export type PressHandoverButton = (
	payload: HandoverActionPayload,
	user: ChatUser,
) => Promise<HandoverOutcome>;

/**
 * Handles a press of 「完了にする」: completes the handover through `press` and redraws the card from the result.
 * No model is involved. Pass the Chat SDK's `ActionEvent` from `chat.onAction` as `event`.
 *
 * An unregistered presser, a stale card and a handover already completed are told only to the presser. A
 * failure to close an issue is posted to the thread, and the card keeps its button.
 *
 * @param locale The thread's language, which the card and what is told are in.
 * @returns `false` if the action is not 「完了にする」, so the caller can route it elsewhere.
 */
export async function handleHandoverAction(
	event: QuestionActionEvent,
	press: PressHandoverButton,
	locale: Locale = DEFAULT_LOCALE,
): Promise<boolean> {
	const payload = parseHandoverAction(event.actionId, event.value);
	if (payload === null) {
		return false;
	}
	const platform = parsePlatform(event.adapter.name);
	if (platform === null) {
		return false;
	}
	const tell = (message: string) =>
		event.thread.postEphemeral(event.user.userId, message, {
			fallbackToDM: false,
		});
	const outcome = await press(payload, {
		platform,
		userId: event.user.userId,
	});
	switch (outcome.kind) {
		case "unregistered":
			await tell(
				"登録されていないため完了にできません。登録済みの人に、agent への登録を頼んでください",
			);
			return true;
		case "rejected":
			await tell(outcome.reason);
			return true;
		case "closed":
			await event.adapter.editMessage(
				event.threadId,
				event.messageId,
				handoverCard(outcome.handover, locale),
			);
			await tell(
				outcome.handover.status === "closing"
					? "ほかの人が完了にしているところです"
					: "この依頼はもう完了しています",
			);
			return true;
		case "completed":
			await event.adapter.editMessage(
				event.threadId,
				event.messageId,
				handoverCard(outcome.handover, locale),
			);
			return true;
		case "failed":
			await event.adapter.editMessage(
				event.threadId,
				event.messageId,
				handoverCard(outcome.handover, locale),
			);
			await event.thread.post(
				`${outcome.reason}。もう一度「完了にする」を押してください`,
			);
			return true;
	}
}
