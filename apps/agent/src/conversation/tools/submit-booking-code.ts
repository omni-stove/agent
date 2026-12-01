import type { BookingPost } from "../../bookings/card";
import { BookingDesk, type BookingDeskDeps } from "../../bookings/desk";
import type { BookingRecord, BookingStatus } from "../../bookings/store";
import type { ConversationTool, UserRegistry } from "../../types";
import { ToolError } from "../errors";
import {
	BOOKING_STATUS_TEXT,
	describeBooking,
	pickBooking,
	requireRegistered,
} from "./booking-input";

/** The input of `submit_booking_code`, as the model sends it. */
export interface SubmitBookingCodeInput {
	code: string;
	/** Omitted to pick the requester's only booking awaiting a code. */
	booking_id?: string;
}

/**
 * What `submit_booking_code` returns to the model: where the booking now stands, the line to post, and its card
 * redrawn in `posts`, which the conversation posts and keeps from the model.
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
 * Builds the conversation tool `submit_booking_code`, with which the requester of a booking awaiting a
 * confirmation code (`awaiting_code`) hands errand the code they replied in the thread, and the booking goes on
 * as a press of 「予約する」 would (`BookingDesk.submitCode`). A booking not awaiting a code is refused without
 * calling errand.
 *
 * @param deps As for `BookingDesk`, built anew for each call over the thread's `store`; `users` the registry.
 */
export function submitBookingCodeTool(
	deps: BookingDeskDeps & { users: UserRegistry },
): ConversationTool<SubmitBookingCodeInput, SubmitBookingCodeOutput> {
	return {
		name: "submit_booking_code",
		description: [
			"Send the booking site the confirmation code (SMS or email) that the user who asked for a booking replied",
			"in the thread, when a booking card asks for one. Pass the code exactly as they wrote it. Omit",
			"`booking_id` unless they have more than one booking waiting for a code. After it returns, post `reply`",
			"as it is.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				code: {
					type: "string",
					description: "The confirmation code as the user replied it.",
				},
				booking_id: {
					type: "string",
					description:
						"The booking the code is for, only when the user has more than one booking waiting for a code.",
				},
			},
			required: ["code"],
			additionalProperties: false,
		},
		async run(input, context) {
			const code = normalizeCode(input.code);
			await requireRegistered(deps.users, context.user);
			const booking = pickBooking(
				deps.store,
				context.user,
				input.booking_id,
				["awaiting_code"],
				"確認コードを待っている予約",
			);
			if (booking.status !== "awaiting_code") {
				throw notAwaiting(booking);
			}
			const outcome = await new BookingDesk(deps).submitCode(
				booking.bookingId,
				code,
				context.user,
			);
			switch (outcome.kind) {
				case "rejected":
					throw new ToolError(outcome.reason);
				case "closed":
					throw notAwaiting(deps.store.find(booking.bookingId) ?? booking);
				case "updated":
					return {
						status: outcome.booking.status,
						booking_id: outcome.booking.bookingId,
						reply: outcome.notice ?? completedReply(outcome.booking),
						posts: [{ kind: "booking", booking: outcome.booking }],
					};
			}
		},
	};
}

function normalizeCode(value: unknown): string {
	const code =
		typeof value === "string"
			? value.normalize("NFKC").replace(/\s+/g, "")
			: "";
	if (code === "") {
		throw new ToolError("確認コードが空です");
	}
	if (!CODE.test(code)) {
		throw new ToolError(
			`確認コードとして読めません: ${code}。届いたコードをそのまま返信してください`,
		);
	}
	return code;
}

function notAwaiting(booking: BookingRecord): ToolError {
	return new ToolError(
		`予約 ${describeBooking(booking)} は確認コードを待っていません（${BOOKING_STATUS_TEXT[booking.status]}）`,
	);
}

function completedReply(booking: BookingRecord): string {
	switch (booking.status) {
		case "booked":
			return booking.confirmationNumber === null
				? "予約が確定しました"
				: `予約が確定しました。予約番号: ${booking.confirmationNumber}`;
		case "awaiting_approval":
			return "空きが変わったため予約していません。新しい条件のカードで確かめて「予約する」を押してください";
		case "handed_off":
			return "予約サイトでの手続きを人にお願いする必要があります。カードのリンクから続きを操作してください";
		case "failed":
			return `予約できませんでした: ${booking.reason ?? "理由は分かりません"}`;
		default:
			return BOOKING_STATUS_TEXT[booking.status];
	}
}
