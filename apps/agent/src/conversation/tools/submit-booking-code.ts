import { type BookingPost, bookedReport } from "../../bookings/card";
import { BookingDesk, type BookingDeskDeps } from "../../bookings/desk";
import { bookingWords } from "../../bookings/messages";
import type { BookingRecord, BookingStatus } from "../../bookings/store";
import type { Locale } from "../../i18n/locale";
import { ToolError } from "../errors";
import {
	type BookingContext,
	describeBooking,
	pickBooking,
} from "./booking-input";

/**
 * The input of the `booking` tool's `submit_code`, as the model sends it. `code` is needed; left out, it is refused
 * by {@link submitBookingCode}.
 */
export interface SubmitBookingCodeInput {
	code?: string;
	/** Omitted to pick the requester's only booking awaiting a code. */
	booking_id?: string;
}

/**
 * What the `booking` tool's `submit_code` returns to the model: where the booking now stands, the line to post,
 * and its card redrawn in `posts`, which the conversation posts and keeps from the model.
 *
 * `status` is `booked` when the code went through, `awaiting_code` when the site did not accept it,
 * `awaiting_approval` when the slot changed and a new booking (`booking_id`) awaits approval on the card, or
 * `handed_off` / `failed`.
 */
export interface SubmitBookingCodeOutput {
	status: BookingStatus;
	booking_id: string;
	reply: string;
	posts: BookingPost[];
}

const CODE = /^[0-9A-Za-z-]{3,32}$/;

/**
 * Hands errand the confirmation code the requester of a booking awaiting one (`awaiting_code`) replied in the
 * thread, and the booking goes on as a press of 「予約する」 would (`BookingDesk.submitCode`). The `submit_code`
 * operation of the `booking` tool runs it; only the booking's requester may, which `BookingDesk` checks.
 *
 * @param deps As for `BookingDesk`, built anew for each call over the thread's `store` and in the language of the
 *   call's thread.
 * @returns Where the booking now stands, the line to post and its card redrawn.
 * @throws {ToolError} When the code is missing or unreadable, or the user has more than one booking awaiting a code
 *   (the model can fix it); or (final) when the booking is not in the thread, is not awaiting a code, or the user
 *   did not ask for it. errand is not called then.
 * @feature booking
 */
export async function submitBookingCode(
	deps: Omit<BookingDeskDeps, "locale">,
	input: SubmitBookingCodeInput,
	context: BookingContext,
): Promise<SubmitBookingCodeOutput> {
	const { locale } = context;
	const code = normalizeCode(input.code, locale);
	const booking = pickBooking(
		deps.store,
		context.user,
		input.booking_id,
		["awaiting_code"],
		"awaiting_code",
		locale,
	);
	if (booking.status !== "awaiting_code") {
		throw notAwaiting(booking, locale);
	}
	const outcome = await new BookingDesk({
		...deps,
		locale: () => locale,
	}).submitCode(booking.bookingId, code, context.user);
	switch (outcome.kind) {
		case "rejected":
			throw new ToolError(outcome.reason, { final: true });
		case "closed":
			throw notAwaiting(deps.store.find(booking.bookingId) ?? booking, locale);
		case "updated":
			return {
				status: outcome.booking.status,
				booking_id: outcome.booking.bookingId,
				reply: outcome.notice ?? completedReply(outcome.booking, locale),
				posts: [{ kind: "booking", booking: outcome.booking }],
			};
	}
}

function normalizeCode(value: unknown, locale: Locale): string {
	const words = bookingWords(locale);
	const code =
		typeof value === "string"
			? value.normalize("NFKC").replace(/\s+/g, "")
			: "";
	if (code === "") {
		throw new ToolError(words.codeEmpty);
	}
	if (!CODE.test(code)) {
		throw new ToolError(words.codeInvalid(code));
	}
	return code;
}

function notAwaiting(booking: BookingRecord, locale: Locale): ToolError {
	const words = bookingWords(locale);
	return new ToolError(
		words.notAwaitingCode(
			describeBooking(booking, locale),
			words.status[booking.status],
		),
		{ final: true },
	);
}

function completedReply(booking: BookingRecord, locale: Locale): string {
	const words = bookingWords(locale);
	switch (booking.status) {
		case "booked":
			return bookedReport(booking, locale);
		case "awaiting_approval":
			return words.codeSlotChanged;
		case "handed_off":
			return words.codeHandedOff;
		case "failed":
			return words.codeFailed(booking.reason);
		default:
			return words.statusReply(words.status[booking.status]);
	}
}
