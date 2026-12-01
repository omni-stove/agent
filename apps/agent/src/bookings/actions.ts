import type { QuestionActionEvent } from "../questions/actions";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import {
	type BookingActionPayload,
	bookingCard,
	parseBookingAction,
} from "./card";
import type { BookingOutcome } from "./desk";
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
 * to the presser.
 *
 * @returns `false` if the action is not a booking card's button, so the caller can route it elsewhere.
 */
export async function handleBookingAction(
	event: BookingActionEvent,
	press: PressBookingButton,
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
	await event.adapter.editMessage(
		event.threadId,
		event.messageId,
		bookingCard(outcome.booking),
	);
	if (outcome.kind === "closed") {
		await tell(closedNotice(outcome.booking.status));
	} else if (outcome.notice !== null) {
		await tell(outcome.notice);
	}
	return true;
}

function closedNotice(status: BookingStatus): string {
	switch (status) {
		case "confirming":
		case "cancelling":
			return "この予約は今、予約サイトで手続きしています";
		// A press on a card drawn before the slot changed lands on the booking that replaced it.
		case "awaiting_approval":
			return "空きが変わったため、新しい条件で確かめてから押してください";
		default:
			return "この予約はもう承認を待っていません";
	}
}
