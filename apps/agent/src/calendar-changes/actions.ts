import type { Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import {
	type CalendarChangeActionPayload,
	calendarChangeCard,
	parseCalendarChangeAction,
} from "./card";
import type { CalendarChangeOutcome } from "./desk";
import { calendarChangeWords } from "./messages";

/**
 * The part of the Chat SDK's `ActionEvent` that {@link handleCalendarChangeAction} uses; the same as a question
 * card's. Pass the event from `chat.onAction` as is.
 */
export type CalendarChangeActionEvent = QuestionActionEvent;

/** Carries out a pressed button: `CalendarChangeDesk.press` of the event's thread. */
export type PressCalendarChangeButton = (
	payload: CalendarChangeActionPayload,
	user: ChatUser,
) => Promise<CalendarChangeOutcome>;

/**
 * Handles a button press on a calendar change card: carries it out through `press` and redraws the card from the
 * result. No model is involved.
 *
 * A refused press (by someone other than the requester, or while the change is being made) is told only to the
 * presser and leaves the card as it is. A press on a change already decided also tells the presser why.
 *
 * @param locale The thread's language, which the card and what is told are in.
 * @returns `false` if the action is not a calendar change card's button, so the caller can route it elsewhere.
 */
export async function handleCalendarChangeAction(
	event: CalendarChangeActionEvent,
	press: PressCalendarChangeButton,
	locale: Locale,
): Promise<boolean> {
	const payload = parseCalendarChangeAction(event.actionId, event.value);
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
	if (outcome.kind === "rejected") {
		await tell(outcome.reason);
		return true;
	}
	// The press has taken effect (the calendar may have changed and the guests been emailed), so a card that cannot
	// be redrawn is logged rather than thrown, which would read as the press having failed.
	try {
		await event.adapter.editMessage(
			event.threadId,
			event.messageId,
			calendarChangeCard(outcome.change, locale),
		);
	} catch (error) {
		console.warn(
			`could not redraw the calendar change card ${event.messageId} in ${event.threadId}`,
			error,
		);
	}
	if (outcome.kind === "closed") {
		await tell(calendarChangeWords(locale).closed[outcome.change.status]);
	}
	return true;
}
