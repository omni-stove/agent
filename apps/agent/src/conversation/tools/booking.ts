import type { ErrandService } from "@agent/errand-contract";
import type { BookingDeskDeps, BookingErrand } from "../../bookings/desk";
import { bookingWords } from "../../bookings/messages";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import {
	type CancelBookingInput,
	type CancelBookingOutput,
	cancelBooking,
} from "./cancel-booking";
import {
	type LinkedGoogleAccounts,
	type PrepareBookingInput,
	type PrepareBookingOutput,
	prepareBooking,
} from "./prepare-booking";
import {
	type SearchBookingSlotsInput,
	type SearchBookingSlotsOutput,
	type SlotCalendar,
	searchBookingSlots,
} from "./search-booking-slots";
import {
	type SubmitBookingCodeInput,
	type SubmitBookingCodeOutput,
	submitBookingCode,
} from "./submit-booking-code";

/**
 * What `booking` does: `search_slots` looks up a venue's free slots, `prepare` fills in its booking page up to the
 * approval card, `submit_code` hands over the confirmation code of a booking awaiting one, and `cancel` cancels one.
 */
export type BookingOperation =
	| "search_slots"
	| "prepare"
	| "submit_code"
	| "cancel";

const OPERATIONS: readonly BookingOperation[] = [
	"search_slots",
	"prepare",
	"submit_code",
	"cancel",
];

/**
 * The input of `booking`, as the model sends it. Which fields are read depends on `operation`: `search_slots` reads
 * those of {@link SearchBookingSlotsInput}; `prepare` those of {@link PrepareBookingInput}; `submit_code` those of
 * {@link SubmitBookingCodeInput}; `cancel` those of {@link CancelBookingInput}.
 */
export interface BookingInput
	extends SearchBookingSlotsInput,
		PrepareBookingInput,
		SubmitBookingCodeInput,
		CancelBookingInput {
	operation: BookingOperation;
}

/** What `booking` returns to the model: the output of its operation. */
export type BookingOutput =
	| SearchBookingSlotsOutput
	| PrepareBookingOutput
	| SubmitBookingCodeOutput
	| CancelBookingOutput;

/** What {@link bookingTool} needs: what a `BookingDesk` is built from, and what searching and preparing reach. */
export interface BookingToolDeps
	extends Omit<BookingDeskDeps, "locale" | "errand"> {
	/** The errand Worker's Service Binding. */
	errand: BookingErrand & Pick<ErrandService, "searchSlots" | "prepareBooking">;
	/** The users' linked Google accounts, for the email `prepare` books with by default. */
	googleAccounts: LinkedGoogleAccounts;
	/** The requester's free/busy, which `search_slots` marks the slots with (`googleCalendarFor`). */
	slotCalendar: SlotCalendar;
	/** Names a handoff errand kept no booking for, in `prepare`; defaults to `crypto.randomUUID`. */
	newId?: () => string;
}

/**
 * Builds the conversation tool `booking`, which takes what to do with a restaurant booking as `operation`:
 *
 * - `search_slots` looks up a venue's free slots on a booking site (`searchBookingSlots`); nothing is booked.
 * - `prepare` has errand fill in the booking page and records the booking awaiting approval, returning its card in
 *   `posts` (`prepareBooking`). Only the requester's press of 「予約する」 on that card books it (`BookingDesk.press`),
 *   never this tool.
 * - `submit_code` hands errand the confirmation code of a booking awaiting one (`submitBookingCode`); only the
 *   booking's requester may.
 * - `cancel` cancels a booking (`cancelBooking`); only its requester may.
 *
 * Register it in the turn's `ToolRegistry` while the thread's bookings are offered.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an unknown operation (the model can fix it), or as the operation refuses its
 *   input.
 * @feature booking
 */
export function bookingTool(
	deps: BookingToolDeps,
): ConversationTool<BookingInput, BookingOutput> {
	return {
		name: "booking",
		description: [
			"Book restaurants for the user who asks.",
			"search_slots looks up the free slots of a restaurant on TableCheck. When offering a slot marked `overlaps_calendar: true`, say it clashes with an event in the user's calendar.",
			"prepare prepares a booking and posts a card for the user who asked to approve it. Only pressing 「予約する」 on the card books; when the user approves in words, tell them to press it.",
			"Prefer a slot found with search_slots. When prepare returns `status` `slot_changed`, offer `alternatives` and prepare again with the one chosen.",
			"submit_code submits the confirmation code for one of this thread's bookings waiting for one, exactly as the user wrote it.",
			"cancel cancels one of this thread's bookings.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"search_slots: free slots; prepare: fill in the booking and post the approval card; submit_code: a confirmation code; cancel: cancel a booking.",
				},
				store_url: {
					type: "string",
					description:
						"For search_slots and prepare: the venue's page on the booking site.",
				},
				party_size: {
					type: "integer",
					minimum: 1,
					description: "For search_slots and prepare: how many people.",
				},
				date: {
					type: "string",
					description: "For search_slots: YYYY-MM-DD.",
				},
				time_from: {
					type: "string",
					description:
						"For search_slots: the earliest start wanted, HH:MM in 24 hours, the venue's local time.",
				},
				time_to: {
					type: "string",
					description:
						"For search_slots: the latest start wanted, HH:MM in 24 hours, the venue's local time.",
				},
				venue: {
					type: "string",
					description: "For prepare: the venue's name.",
				},
				starts_at: {
					type: "string",
					description:
						"For prepare: when the visit starts, ISO 8601 with the venue's UTC offset.",
				},
				name: {
					type: "string",
					description:
						"For prepare: family name and given name, separated by a space (山田 太郎).",
				},
				phone: {
					type: "string",
					description: "For prepare: the phone number to book with.",
				},
				email: {
					type: "string",
					description:
						"For prepare: the email address to book with. Omit when the user gives none.",
				},
				requests: {
					type: ["string", "null"],
					description:
						"For prepare: the user's requests to the venue; null when none.",
				},
				code: {
					type: "string",
					description:
						"For submit_code: the confirmation code, exactly as the user wrote it.",
				},
				booking_id: {
					type: "string",
					description:
						"For submit_code and cancel: the booking to act on, only when the user has more than one waiting for a code (submit_code) or that can be cancelled (cancel).",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "search_slots":
					return searchBookingSlots(
						{ errand: deps.errand, calendar: deps.slotCalendar },
						input,
						context,
					);
				case "prepare":
					return prepareBooking(deps, input, context);
				case "submit_code":
					return submitBookingCode(deps, input, context);
				case "cancel":
					return cancelBooking(deps, input, context);
				default:
					throw new ToolError(
						bookingWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}
