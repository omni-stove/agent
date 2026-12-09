import type { LocaleSource } from "../i18n/locale";
import { mention } from "../questions/card";
import { formatStartsAt } from "./card";
import { bookingWords } from "./messages";
import type { BookingStore } from "./store";

/** The `kind` of the notice that reminds the requester of a booked booking the day before. */
export const BOOKING_REMINDER_KIND = "booking_reminder";

/**
 * The notice `BookingDeskDeps.scheduleNotice` schedules once a booking is booked, and
 * {@link handleBookingReminder} receives. A type rather than an interface, so that it is assignable to the thread's
 * `NoticePayload`, whose index signature an interface does not satisfy.
 */
export type BookingReminderNotice = {
	kind: typeof BOOKING_REMINDER_KIND;
	bookingId: string;
};

/**
 * Schedules `payload` to be handed to {@link handleBookingReminder} at `at`; the thread's `scheduleNotice` satisfies
 * it.
 */
export type BookingNoticeScheduler = (
	at: Date,
	payload: BookingReminderNotice,
) => Promise<unknown>;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const REMINDER_HOUR_JST = 12;

/**
 * Returns when to remind of a visit at `startsAt` (a `LocalDateTime` with its offset): 12:00 JST on the day before
 * the visit's date in JST, in Unix epoch milliseconds; `null` when `startsAt` cannot be read.
 */
export function bookingReminderAt(startsAt: string): number | null {
	const visit = Date.parse(startsAt);
	if (!Number.isFinite(visit)) {
		return null;
	}
	const inJst = new Date(visit + JST_OFFSET_MS);
	return (
		Date.UTC(
			inJst.getUTCFullYear(),
			inJst.getUTCMonth(),
			inJst.getUTCDate() - 1,
			REMINDER_HOUR_JST,
		) - JST_OFFSET_MS
	);
}

/** What {@link handleBookingReminder} reads the booking from and writes in. */
export interface BookingReminderDeps {
	/** The thread's bookings. */
	store: BookingStore;
	/** The thread's language, which the reminder is written in. */
	locale: LocaleSource;
}

/** Where {@link handleBookingReminder} posts; the thread's `NoticePoster` satisfies it. */
export interface BookingReminderPoster {
	/** Posts Markdown to the thread. */
	thread(markdown: string): Promise<void>;
}

/**
 * Handles a {@link BookingReminderNotice} whose schedule woke up: when the booking is still `booked`, posts to the
 * thread a reminder that mentions the requester and gives the venue, the date and time, the party size and the
 * booking number. A booking cancelled since (or being cancelled, or no longer in the thread) gets nothing, and a
 * payload that is not a reminder is logged and dropped. Register it for {@link BOOKING_REMINDER_KIND} with the
 * thread's `handleNotices`.
 *
 * @throws What posting throws, so that the schedule retries the notice; nothing is recorded before posting, so a
 *   retry posts once.
 */
export async function handleBookingReminder(
	deps: BookingReminderDeps,
	payload: unknown,
	post: BookingReminderPoster,
): Promise<void> {
	const bookingId = reminderBookingId(payload);
	if (bookingId === null) {
		console.warn(`booking reminder dropped: ${JSON.stringify(payload)}`);
		return;
	}
	const booking = deps.store.find(bookingId);
	if (booking?.status !== "booked") {
		return;
	}
	const locale = deps.locale();
	const words = bookingWords(locale);
	await post.thread(
		[
			words.reminder(
				mention(booking.requestedBy),
				booking.venue,
				formatStartsAt(booking.details.startsAt, locale),
				words.partySize(booking.details.partySize),
			),
			words.bookingNumber(booking.confirmationNumber),
		].join("\n"),
	);
}

function reminderBookingId(payload: unknown): string | null {
	if (typeof payload !== "object" || payload === null) {
		return null;
	}
	const { kind, bookingId } = payload as Record<string, unknown>;
	return kind === BOOKING_REMINDER_KIND &&
		typeof bookingId === "string" &&
		bookingId !== ""
		? bookingId
		: null;
}
