import type { BookingPost } from "../../bookings/card";
import {
	type BookingCancelOutcome,
	BookingDesk,
	type BookingDeskDeps,
} from "../../bookings/desk";
import { bookingWords } from "../../bookings/messages";
import { CANCELLABLE_STATUSES } from "../../bookings/store";
import type { Locale } from "../../i18n/locale";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { describeBooking, pickBooking } from "./booking-input";

/** The input of `cancel_booking`, as the model sends it. */
export interface CancelBookingInput {
	/** Omitted to pick the requester's only booking that can be cancelled. */
	booking_id?: string;
}

/**
 * What `cancel_booking` returns to the model.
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
 * Builds the conversation tool `cancel_booking`, with which the requester of a booking cancels it
 * (`BookingDesk.cancel`): a booking awaiting approval or a code is dropped, and a booked one is cancelled on the
 * site with errand's `cancelBooking`, after which its event is deleted from the requester's Google Calendar.
 *
 * @param deps As for `BookingDesk`, built anew for each call over the thread's `store` and in the language of the
 *   call's thread.
 */
export function cancelBookingTool(
	deps: Omit<BookingDeskDeps, "locale">,
): ConversationTool<CancelBookingInput, CancelBookingOutput> {
	return {
		name: "cancel_booking",
		description: ["Cancel one of this thread's bookings."].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				booking_id: {
					type: "string",
					description:
						"The booking to cancel, only when the user has more than one that can be cancelled.",
				},
			},
			additionalProperties: false,
		},
		async run(input, context) {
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
		},
	};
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
