import type { Locale } from "../i18n/locale";
import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import {
	type BookingActionPayload,
	bookedReport,
	bookingCard,
	parseBookingAction,
} from "./card";
import type { BookingOutcome } from "./desk";
import { bookingWords } from "./messages";
import type { BookingStatus } from "./store";

/**
 * The part of the Chat SDK's `ActionEvent` that {@link handleBookingAction} uses; the same as a question card's.
 * Pass the event from `chat.onAction` as is.
 */
export type BookingActionEvent = QuestionActionEvent;

/** Carries out a pressed button: `BookingDesk.press` of the event's thread. */
export type PressBookingButton = (
	payload: BookingActionPayload,
	user: ChatUser,
) => Promise<BookingOutcome>;

/**
 * Handles a button press on a booking card: carries it out through `press` and redraws the card from the result.
 * No model is involved.
 *
 * A press by someone other than the requester, and a press on a booking no longer awaiting approval, are told only
 * to the presser. A press that booked the booking is also reported to the thread ({@link bookedReport}), with the
 * booking number and the calendar event's link.
 *
 * @param locale The thread's language, which the card and what is told are in.
 * @returns `false` if the action is not a booking card's button, so the caller can route it elsewhere.
 */
export async function handleBookingAction(
	event: BookingActionEvent,
	press: PressBookingButton,
	locale: Locale,
): Promise<boolean> {
	const payload = parseBookingAction(event.actionId, event.value);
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
	// The press has taken effect on the site by now, so a card that cannot be redrawn must not keep the thread
	// from hearing how it went.
	try {
		await event.adapter.editMessage(
			event.threadId,
			event.messageId,
			bookingCard(outcome.booking, locale),
		);
	} catch (error) {
		console.warn(
			`could not redraw the booking card ${event.messageId} in ${event.threadId}`,
			error,
		);
	}
	if (outcome.kind === "closed") {
		await tell(closedNotice(outcome.booking.status, locale));
		return true;
	}
	if (outcome.booking.status === "booked" && outcome.restored !== true) {
		await event.thread.post(bookedReport(outcome.booking, locale));
	}
	if (outcome.notice !== null) {
		await tell(outcome.notice);
	}
	return true;
}

function closedNotice(status: BookingStatus, locale: Locale): string {
	const words = bookingWords(locale);
	switch (status) {
		case "confirming":
		case "cancelling":
			return words.closedInProgress;
		// A press on a card drawn before the slot changed lands on the booking that replaced it.
		case "awaiting_approval":
			return words.closedReplaced;
		default:
			return words.closed;
	}
}
