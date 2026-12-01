import type { BookingPost } from "../../bookings/card";
import {
	type BookingCalendarRemoval,
	type BookingCancelOutcome,
	BookingDesk,
	type BookingDeskDeps,
} from "../../bookings/desk";
import { CANCELLABLE_STATUSES } from "../../bookings/store";
import type { ConversationTool, UserRegistry } from "../../types";
import { ToolError } from "../errors";
import {
	BOOKING_STATUS_TEXT,
	describeBooking,
	pickBooking,
	requireRegistered,
} from "./booking-input";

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
 * @param deps As for `BookingDesk`, built anew for each call over the thread's `store`; `users` the registry.
 */
export function cancelBookingTool(
	deps: BookingDeskDeps & { users: UserRegistry },
): ConversationTool<CancelBookingInput, CancelBookingOutput> {
	return {
		name: "cancel_booking",
		description: [
			"Cancel a booking made in this thread, when the user who asked for it clearly asks to cancel it. One",
			"waiting for approval or a code is dropped; a booked one is cancelled on the booking site and its event",
			"removed from their Google Calendar. Omit `booking_id` unless they have more than one booking that can",
			"be cancelled. After it returns, post `reply` as it is.",
		].join(" "),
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
			await requireRegistered(deps.users, context.user);
			const booking = pickBooking(
				deps.store,
				context.user,
				input.booking_id,
				CANCELLABLE_STATUSES,
				"取り消せる予約",
			);
			const outcome = await new BookingDesk(deps).cancel(
				booking.bookingId,
				context.user,
			);
			return output(outcome);
		},
	};
}

function output(outcome: BookingCancelOutcome): CancelBookingOutput {
	switch (outcome.kind) {
		case "rejected":
			throw new ToolError(outcome.reason);
		case "closed":
			throw new ToolError(
				`予約 ${describeBooking(outcome.booking)} は取り消せません（${BOOKING_STATUS_TEXT[outcome.booking.status]}）`,
			);
		case "cancelled": {
			const { booking } = outcome;
			const lines = [
				booking.confirmationNumber === null
					? `予約を取り消しました: ${describeBooking(booking)}`
					: `予約を取り消しました（予約番号: ${booking.confirmationNumber}）: ${describeBooking(booking)}`,
			];
			const calendar = CALENDAR_LINES[outcome.calendar ?? "none"];
			if (calendar !== null) {
				lines.push(calendar);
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
					`予約を取り消せませんでした。予約はまだ有効です: ${outcome.reason}`,
					...(outcome.url === null
						? []
						: [`予約ページで取り消してください: ${outcome.url}`]),
				].join("\n"),
			};
	}
}

type CalendarLine = BookingCalendarRemoval | "none";

const CALENDAR_LINES: Record<CalendarLine, string | null> = {
	none: null,
	removed: "📅 カレンダーの予定も消しました",
	absent: "📅 カレンダーの予定はもう消えていました",
	unavailable:
		"📅 カレンダーに書ける Google 連携が無いため、予定は消せていません。手で消してください",
	failed: "📅 カレンダーの予定を消せませんでした。手で消してください",
};
