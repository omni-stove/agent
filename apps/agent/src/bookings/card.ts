import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Divider,
	Image,
} from "chat";
import type { Locale } from "../i18n/locale";
import { mention } from "../questions/card";
import type { ThreadPost } from "../types";
import { type BookingWords, bookingWords } from "./messages";
import type { BookingRecord } from "./store";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>
	| ReturnType<typeof Image>;

/**
 * Every action ID on a booking card starts with this, so the action handler can tell its buttons apart from a
 * question card's (`question:`) and a decision card's (`decision:`).
 */
export const BOOKING_ACTION_PREFIX = "booking:";

/**
 * What a booking card's button asks for, carried in the button's value as JSON: `confirm` (「予約する」) or
 * `abort` (「やめる」) errand's booking `bookingId`.
 */
export interface BookingActionPayload {
	kind: "confirm" | "abort";
	bookingId: string;
}

/**
 * Builds the card of a booking, and the card that replaces it as the booking moves on.
 *
 * Every card shows the venue, date and time, party size, name, contact, requests and the latest screenshot of the
 * booking page. Then, by status: while awaiting approval, 「予約する」 and 「やめる」 for the requester (with why it
 * is asked again, when the slot changed); once booked, the booking number and whether the confirmation mail was
 * found and the event added to the calendar; while the site waits for a code, where it was sent and that the
 * requester is to reply it in the thread; when handed off, why and the booking page's link; when failed, why.
 *
 * Button action IDs start with {@link BOOKING_ACTION_PREFIX}; the value is a {@link BookingActionPayload} (read it
 * with {@link parseBookingAction}).
 *
 * @param locale The thread's language, which the card's own words are in.
 * @feature booking
 */
export function bookingCard(
	booking: BookingRecord,
	locale: Locale,
): CardElement {
	const words = bookingWords(locale);
	const children: CardPart[] = [];
	if (booking.status === "awaiting_approval" && booking.notice !== null) {
		children.push(CardText(words.notice(booking.notice)));
	}
	children.push(CardText(detailLines(booking, locale).join("\n")));
	if (booking.screenshotUrl !== null) {
		children.push(
			Image({ url: booking.screenshotUrl, alt: words.screenshotAlt }),
		);
	}
	children.push(Divider(), ...statusParts(booking, words));
	const title =
		booking.status === "cancelled" && wasBooked(booking)
			? words.cancelledAfterBookedTitle
			: words.titles[booking.status];
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({ title, children }) as CardElement;
}

/**
 * A booking's card to post to the thread, as a conversation's `booking` tool returns it in `posts`. Build the card
 * with {@link bookingCard}, and remember the posted message as the booking's card.
 */
export interface BookingPost {
	kind: "booking";
	booking: BookingRecord;
}

/**
 * Whether `booking` has been booked on the site at some point, also when it is being cancelled or was cancelled
 * since: the follow-up (mail and calendar) is recorded right after a booking is booked, and only then.
 */
export function wasBooked(booking: BookingRecord): boolean {
	return booking.mail !== null || booking.confirmationNumber !== null;
}

/**
 * Reads the payload of a booking card's button.
 *
 * @param actionId The pressed button's action ID.
 * @param value The pressed button's value.
 * @returns The payload, or `null` if the action is not a booking card's button or its value is malformed (a card
 *   from an older version, or a forged request).
 */
export function parseBookingAction(
	actionId: string,
	value: string | undefined,
): BookingActionPayload | null {
	if (!actionId.startsWith(BOOKING_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const { kind, bookingId } = parsed as Record<string, unknown>;
	if (
		(kind !== "confirm" && kind !== "abort") ||
		typeof bookingId !== "string" ||
		bookingId === ""
	) {
		return null;
	}
	return { kind, bookingId };
}

/**
 * Formats a `LocalDateTime` as the venue's local date and time in `locale`, e.g. 「2026-12-24（木）19:30」 or
 * "Thu, Dec 24, 2026 at 19:30". A value that is not `YYYY-MM-DDTHH:MM…` is returned as it is.
 */
export function formatStartsAt(startsAt: string, locale: Locale): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(startsAt);
	if (match === null) {
		return startsAt;
	}
	const [, year, month, day, hour, minute] = match;
	// The weekday of the venue's local date, which is what the digits are; the offset does not move it.
	const weekday = new Date(
		Date.UTC(Number(year), Number(month) - 1, Number(day)),
	).getUTCDay();
	const words = bookingWords(locale);
	return words.dateTime({
		year,
		month,
		day,
		hour,
		minute,
		weekday: words.weekdays[weekday] ?? "",
	});
}

function detailLines(booking: BookingRecord, locale: Locale): string[] {
	const { details } = booking;
	const words = bookingWords(locale);
	return [
		words.venueLine(booking.venue, details.storeUrl),
		words.dateTimeLine(formatStartsAt(details.startsAt, locale)),
		words.partySizeLine(words.partySize(details.partySize)),
		words.nameLine(details.name),
		words.contactLine(details.phone, details.email),
		words.requestsLine(
			details.requests === null || details.requests.trim() === ""
				? null
				: details.requests,
		),
	];
}

function statusParts(booking: BookingRecord, words: BookingWords): CardPart[] {
	const requester = mention(booking.requestedBy);
	switch (booking.status) {
		case "awaiting_approval":
			return [
				Actions([
					button("confirm", words.confirmButton, booking.bookingId, "primary"),
					button("abort", words.abortButton, booking.bookingId),
				]),
				CardText(words.onlyRequesterPresses(requester)),
			];
		case "confirming":
			return [CardText(words.confirming)];
		case "cancelling":
			return [CardText(words.cancelling)];
		case "awaiting_code":
			return [CardText(words.awaitingCode(requester, booking.code))];
		case "booked":
			return [CardText(bookedLines(booking, words).join("\n"))];
		case "handed_off":
			return [CardText(handoffLines(booking, words).join("\n"))];
		case "failed":
			return [CardText(words.failed(booking.reason))];
		case "cancelled":
			return [
				CardText(
					wasBooked(booking)
						? words.cancelledAfterBooked(requester, booking.confirmationNumber)
						: words.droppedBeforeBooking(requester),
				),
			];
		case "replaced":
			return [CardText(words.replaced)];
	}
}

/**
 * The message posted to the thread once a booking is booked, by a press of 「予約する」 or a confirmation code:
 * who asked, the venue, date and time and party size, the booking number, and what came of the confirmation mail
 * and the calendar event, with the event's link. When the requester's Google link lacked a scope for either, it
 * asks them to link Google again.
 *
 * @param locale The thread's language, which the message is written in.
 */
export function bookedReport(booking: BookingRecord, locale: Locale): string {
	const { details } = booking;
	const words = bookingWords(locale);
	return [
		words.bookedReport(
			mention(booking.requestedBy),
			booking.venue,
			formatStartsAt(details.startsAt, locale),
			words.partySize(details.partySize),
		),
		words.bookingNumber(booking.confirmationNumber),
		...followUpLines(booking, words),
	].join("\n");
}

/**
 * Returns what to post when `booking` moved outside of a press: its card, which redraws the one the thread has, and
 * the {@link bookedReport} when it is booked.
 *
 * @param locale The thread's language.
 */
export function bookingUpdatePosts(
	booking: BookingRecord & { restored?: true },
	locale: Locale,
): ThreadPost[] {
	return booking.status === "booked" && booking.restored !== true
		? [
				{ kind: "booking", booking },
				{ kind: "markdown", text: bookedReport(booking, locale) },
			]
		: [{ kind: "booking", booking }];
}

function bookedLines(booking: BookingRecord, words: BookingWords): string[] {
	return [
		words.bookedLine(booking.confirmationNumber),
		...followUpLines(booking, words),
	];
}

function followUpLines(booking: BookingRecord, words: BookingWords): string[] {
	const lines: string[] = [];
	if (booking.mail !== null) {
		lines.push(words.mail[booking.mail]);
	}
	const { calendar } = booking;
	if (calendar !== null) {
		switch (calendar.state) {
			case "added":
				lines.push(words.calendarAdded(calendar.url));
				break;
			case "unavailable":
				lines.push(words.calendarUnavailable);
				break;
			case "failed":
				lines.push(words.calendarFailed);
				break;
		}
	}
	if (booking.mail === "unavailable") {
		lines.push(words.linkMail);
	}
	if (calendar?.state === "unavailable") {
		lines.push(words.relinkGoogle);
	}
	return lines;
}

function handoffLines(booking: BookingRecord, words: BookingWords): string[] {
	const { handoff } = booking;
	if (handoff === null) {
		return [words.handoff(booking.reason ?? words.handoffWithoutReason)];
	}
	const lines = [words.handoff(words.handoffReason[handoff.reason])];
	if (booking.reason !== null && booking.reason.trim() !== "") {
		lines.push(booking.reason);
	}
	lines.push(words.continueOnPage(handoff.url));
	return lines;
}

function button(
	kind: BookingActionPayload["kind"],
	label: string,
	bookingId: string,
	style?: "primary",
) {
	const payload: BookingActionPayload = { kind, bookingId };
	return Button({
		id: `${BOOKING_ACTION_PREFIX}${kind}`,
		label,
		value: JSON.stringify(payload),
		...(style === undefined ? {} : { style }),
	});
}
