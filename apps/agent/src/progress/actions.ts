import type { Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import {
	type HandoverActionPayload,
	handoverCard,
	parseHandoverAction,
} from "./card";
import type { HandoverOutcome } from "./desk";
import { progressWords } from "./messages";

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
	locale: Locale,
): Promise<boolean> {
	const words = progressWords(locale);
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
			await tell(words.unregistered);
			return true;
		case "rejected":
			await tell(outcome.reason);
			return true;
		case "closed":
			await event.adapter.editMessage(
				event.threadId,
				event.messageId,
				handoverCard(outcome.handover, event.threadId, locale),
			);
			await tell(
				outcome.handover.status === "closing"
					? words.beingCompleted
					: words.alreadyCompleted,
			);
			return true;
		case "completed":
			await event.adapter.editMessage(
				event.threadId,
				event.messageId,
				handoverCard(outcome.handover, event.threadId, locale),
			);
			return true;
		case "failed":
			await event.adapter.editMessage(
				event.threadId,
				event.messageId,
				handoverCard(outcome.handover, event.threadId, locale),
			);
			await event.thread.post(words.pressAgain(outcome.reason));
			return true;
	}
}
