import type { BookingPost } from "../../bookings/card";
import {
	type BookingCancelOutcome,
	BookingDesk,
	type BookingDeskDeps,
} from "../../bookings/desk";
import { bookingWords } from "../../bookings/messages";
import { CANCELLABLE_STATUSES } from "../../bookings/store";
import type { Locale } from "../../i18n/locale";
import { ToolError } from "../errors";
import {
	type BookingContext,
	describeBooking,
	pickBooking,
} from "./booking-input";

/** The input of the `booking` tool's `cancel`, as the model sends it. */
export interface CancelBookingInput {
	/** Omitted to pick the requester's only booking that can be cancelled. */
	booking_id?: string;
}

/**
 * What the `booking` tool's `cancel` returns to the model.
 *
 * - `cancelled`: the booking was dropped, or cancelled on the site when it was booked; its card, redrawn, is in
 *   `posts`, which the conversation posts and keeps from the model.
 * - `kept`: the booked booking could not be cancelled and is still booked; `reply` says why and, when errand
 *   handed it over, where to cancel it by hand.
 */
export type CancelBookingOutput =
	| {
			status: "cancelled";
			booking_id: string;
			reply: string;
			posts: BookingPost[];
	  }
	| { status: "kept"; booking_id: string; reply: string };

/**
 * Cancels one of the thread's bookings (`BookingDesk.cancel`): a booking awaiting approval or a code is dropped,
 * and a booked one is cancelled on the site with errand's `cancelBooking`, after which its event is deleted from
 * the requester's Google Calendar. The `cancel` operation of the `booking` tool runs it; only the booking's
 * requester may, which `BookingDesk` checks.
 *
 * @param deps As for `BookingDesk`, built anew for each call over the thread's `store` and in the language of the
 *   call's thread.
 * @returns The cancelled booking's card, or why a booked one is kept.
 * @throws {ToolError} When the user has more than one booking that can be cancelled (the model can fix it), or
 *   (final) when the booking is not in the thread, cannot be cancelled, or the user did not ask for it.
 * @feature booking
 */
export async function cancelBooking(
	deps: Omit<BookingDeskDeps, "locale">,
	input: CancelBookingInput,
	context: BookingContext,
): Promise<CancelBookingOutput> {
	const { locale } = context;
	const booking = pickBooking(
		deps.store,
		context.user,
		input.booking_id,
		CANCELLABLE_STATUSES,
		"cancellable",
		locale,
	);
	const outcome = await new BookingDesk({
		...deps,
		locale: () => locale,
	}).cancel(booking.bookingId, context.user);
	return output(outcome, locale);
}

function output(
	outcome: BookingCancelOutcome,
	locale: Locale,
): CancelBookingOutput {
	const words = bookingWords(locale);
	switch (outcome.kind) {
		case "rejected":
			throw new ToolError(outcome.reason, { final: true });
		case "closed":
			throw new ToolError(
				words.notCancellable(
					describeBooking(outcome.booking, locale),
					words.status[outcome.booking.status],
				),
				{ final: true },
			);
		case "cancelled": {
			const { booking } = outcome;
			const lines = [
				words.cancelled(
					describeBooking(booking, locale),
					booking.confirmationNumber,
				),
			];
			if (outcome.calendar !== null) {
				lines.push(words.calendarRemoval[outcome.calendar]);
			}
			return {
				status: "cancelled",
				booking_id: booking.bookingId,
				reply: lines.join("\n"),
				posts: [{ kind: "booking", booking }],
			};
		}
		case "kept":
			return {
				status: "kept",
				booking_id: outcome.booking.bookingId,
				reply: [
					words.kept(outcome.reason),
					...(outcome.url === null ? [] : [words.cancelOnPage(outcome.url)]),
				].join("\n"),
			};
	}
}
