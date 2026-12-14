import type {
	BookingDetails,
	CodeChannel,
	HandoffReason,
} from "@agent/errand-contract";
import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { ChatUser, Platform } from "../types";

type Row = Record<string, SqlValue>;

/**
 * Where a booking of the thread stands, as its card shows it.
 *
 * - `awaiting_approval`: errand stopped before the site's final button; the card asks the requester to approve.
 * - `confirming`: 「予約する」 was pressed and errand is completing the booking.
 * - `cancelling`: 「やめる」 was pressed and errand is dropping the booking.
 * - `awaiting_code`: the site asked for a confirmation code, which the requester is to reply in the thread.
 * - `booked`: the site confirmed the booking.
 * - `handed_off`: errand cannot go on; the requester continues on the booking page.
 * - `failed`: errand could not book.
 * - `cancelled`: the requester dropped the booking before it was confirmed.
 * - `replaced`: the slot changed before it was confirmed, and a new booking (`replacedBy`) took over its card.
 */
export type BookingStatus =
	| "awaiting_approval"
	| "confirming"
	| "cancelling"
	| "awaiting_code"
	| "booked"
	| "handed_off"
	| "failed"
	| "cancelled"
	| "replaced";

/**
 * Whether the confirmation mail of a booked booking was found in the requester's Gmail.
 *
 * - `matched`: a mail from the site with the booking number was found.
 * - `not_found`: no such mail was found.
 * - `unavailable`: the requester has no Google link that can search mail, so it was not searched.
 * - `failed`: the search failed.
 */
export type BookingMailCheck =
	| "matched"
	| "not_found"
	| "unavailable"
	| "failed";

/**
 * Whether a booked booking was added to the requester's Google Calendar.
 *
 * - `added`: the event was added (`eventId`, and `url` when Google answered one).
 * - `unavailable`: the requester has no Google link that can write events.
 * - `failed`: adding it failed.
 */
export type BookingCalendarEntry =
	| { state: "added"; eventId: string; url: string | null }
	| { state: "unavailable" | "failed" };

/** A booking of the thread, as stored in its `bookings` table. */
export interface BookingRecord {
	/** errand's booking ID (`Booking.id`). */
	bookingId: string;
	/** Who asked for the booking; the only one who may press its card's buttons. */
	requestedBy: ChatUser;
	/** The chat message ID of the booking's card; `null` until it has been posted. */
	cardMessageId: string | null;
	status: BookingStatus;
	/** The venue's name as the requester knows it, shown on the card and used for the calendar and the mail. */
	venue: string;
	/** What errand entered on the booking page. */
	details: BookingDetails;
	/** The latest screenshot of the booking page that the card shows; `null` when there is none. */
	screenshotUrl: string | null;
	/** Why the booking is asked again (the slot changed since the previous card); `null` for a first ask. */
	notice: string | null;
	/** The site's booking number once booked; `null` before, and when the site showed none. */
	confirmationNumber: string | null;
	/** Why the booking failed or was handed off, for a person to read; `null` otherwise. */
	reason: string | null;
	/** Set while `handed_off`: why, and the booking page with the known details filled in. */
	handoff: { reason: HandoffReason; url: string } | null;
	/** Set while `awaiting_code`: where the site sent the code. */
	code: { channel: CodeChannel; destination: string } | null;
	/** Set once a booked booking's confirmation mail has been looked for. */
	mail: BookingMailCheck | null;
	/** Set once a booked booking has been put on the calendar, or that failed. */
	calendar: BookingCalendarEntry | null;
	/** The booking that took over this one's card; set only while `replaced`. */
	replacedBy: string | null;
	/** When 「予約する」 or 「やめる」 was pressed, in Unix epoch milliseconds; `null` until then. */
	pressedAt: number | null;
	/** Unix epoch milliseconds. */
	createdAt: number;
	updatedAt: number;
}

/** A booking errand has prepared, to be recorded awaiting the requester's approval. */
export interface NewBooking {
	bookingId: string;
	requestedBy: ChatUser;
	venue: string;
	details: BookingDetails;
	screenshotUrl: string | null;
	notice?: string | null;
}

/**
 * How a pressed booking ended up, written by {@link BookingStore.settle}. `screenshotUrl` replaces the card's
 * screenshot; `null` keeps the one it has.
 */
export type BookingSettlement =
	| {
			status: "booked";
			confirmationNumber: string | null;
			screenshotUrl: string | null;
	  }
	| {
			status: "awaiting_code";
			/** `null` with `destination` when errand is known to wait for the code but not where it was sent. */
			channel: CodeChannel | null;
			destination: string | null;
			screenshotUrl: string | null;
	  }
	| {
			status: "handed_off";
			handoffReason: HandoffReason;
			url: string;
			reason: string | null;
			screenshotUrl: string | null;
	  }
	| { status: "failed"; reason: string; screenshotUrl: string | null }
	| { status: "cancelled"; screenshotUrl?: string | null };

/** The statuses from which a booking can be cancelled with {@link BookingStore.claimCancel}. */
export const CANCELLABLE_STATUSES = [
	"awaiting_approval",
	"awaiting_code",
	"booked",
] as const satisfies readonly BookingStatus[];

/** A status in {@link CANCELLABLE_STATUSES}. */
export type CancellableStatus = (typeof CANCELLABLE_STATUSES)[number];

/**
 * The thread's bookings, in its `bookings` table (see `migrateThreadSchema`).
 *
 * Every method runs synchronously, so a caller that claims a booking and then calls errand sees no other event of
 * the thread in between: of two presses arriving together, only the first claims it. Build one over the thread
 * Agent's storage; tests over node:sqlite.
 */
export class BookingStore {
	readonly #run: SqlRun;
	readonly #now: () => number;

	/**
	 * @param run Executes one statement on a database migrated by `migrateThreadSchema`; see {@link SqlRun}.
	 * @param now Unix epoch milliseconds; defaults to `Date.now`.
	 */
	constructor(run: SqlRun, now: () => number = Date.now) {
		this.#run = run;
		this.#now = now;
	}

	/**
	 * Records a booking awaiting approval. A booking ID recorded before is left as it is and returned.
	 *
	 * @throws {RangeError} If the booking ID or the venue is blank.
	 */
	create(input: NewBooking): BookingRecord {
		if (input.bookingId === "") {
			throw new RangeError("the booking ID is empty");
		}
		const venue = input.venue.trim();
		if (venue === "") {
			throw new RangeError("the venue's name is empty");
		}
		const now = this.#now();
		const [inserted] = this.#run(
			`INSERT INTO bookings (booking_id, requested_by_platform, requested_by_user_id, status, venue, details, screenshot_url, notice, created_at, updated_at)
			VALUES (?, ?, ?, 'awaiting_approval', ?, ?, ?, ?, ?, ?)
			ON CONFLICT (booking_id) DO NOTHING
			RETURNING *`,
			input.bookingId,
			input.requestedBy.platform,
			input.requestedBy.userId,
			venue,
			JSON.stringify(input.details),
			input.screenshotUrl,
			input.notice ?? null,
			now,
			now,
		);
		return inserted === undefined
			? this.#existing(input.bookingId)
			: toBooking(inserted);
	}

	/**
	 * Records a booking errand handed over while preparing it (an unsupported site, a CAPTCHA, a login…), so that
	 * its card shows why and the booking page to go on from. A booking ID recorded before is left as it is and
	 * returned.
	 *
	 * @throws {RangeError} If the booking ID, the venue or the URL is blank.
	 */
	recordHandoff(
		input: NewBooking & {
			handoffReason: HandoffReason;
			url: string;
			reason: string | null;
		},
	): BookingRecord {
		if (input.bookingId === "") {
			throw new RangeError("the booking ID is empty");
		}
		const venue = input.venue.trim();
		if (venue === "") {
			throw new RangeError("the venue's name is empty");
		}
		if (input.url.trim() === "") {
			throw new RangeError("the booking page's URL is empty");
		}
		const now = this.#now();
		const [inserted] = this.#run(
			`INSERT INTO bookings (booking_id, requested_by_platform, requested_by_user_id, status, venue, details, screenshot_url, reason, handoff_reason, handoff_url, created_at, updated_at)
			VALUES (?, ?, ?, 'handed_off', ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (booking_id) DO NOTHING
			RETURNING *`,
			input.bookingId,
			input.requestedBy.platform,
			input.requestedBy.userId,
			venue,
			JSON.stringify(input.details),
			input.screenshotUrl,
			input.reason,
			input.handoffReason,
			input.url,
			now,
			now,
		);
		return inserted === undefined
			? this.#existing(input.bookingId)
			: toBooking(inserted);
	}

	find(bookingId: string): BookingRecord | null {
		const [row] = this.#run(
			"SELECT * FROM bookings WHERE booking_id = ?",
			bookingId,
		);
		return row === undefined ? null : toBooking(row);
	}

	/**
	 * Returns the booking that now holds `bookingId`'s card: `bookingId` itself, or, once the slot changed, the
	 * booking that replaced it (following every replacement). `null` if there is no such booking.
	 */
	current(bookingId: string): BookingRecord | null {
		let booking = this.find(bookingId);
		const seen = new Set<string>();
		while (
			booking !== null &&
			booking.replacedBy !== null &&
			!seen.has(booking.bookingId)
		) {
			seen.add(booking.bookingId);
			booking = this.find(booking.replacedBy);
		}
		return booking;
	}

	rememberCard(bookingId: string, messageId: string): void {
		this.#run(
			"UPDATE bookings SET card_message_id = ?, updated_at = ? WHERE booking_id = ?",
			messageId,
			this.#now(),
			bookingId,
		);
	}

	/**
	 * Moves a booking awaiting approval to `confirming` or `cancelling`, noting when it was pressed.
	 *
	 * @returns The claimed booking, or `null` if it is not awaiting approval (pressed before, or no such booking).
	 */
	claim(
		bookingId: string,
		status: "confirming" | "cancelling",
	): BookingRecord | null {
		const now = this.#now();
		const [row] = this.#run(
			`UPDATE bookings SET status = ?, pressed_at = ?, updated_at = ?
			WHERE booking_id = ? AND status = 'awaiting_approval'
			RETURNING *`,
			status,
			now,
			now,
			bookingId,
		);
		return row === undefined ? null : toBooking(row);
	}

	/**
	 * Puts a claimed booking back to awaiting approval, for when errand is known not to have acted on it.
	 *
	 * @throws If the booking is not `confirming` or `cancelling`.
	 */
	release(bookingId: string): BookingRecord {
		const [row] = this.#run(
			`UPDATE bookings SET status = 'awaiting_approval', pressed_at = NULL, updated_at = ?
			WHERE booking_id = ? AND status IN ('confirming', 'cancelling')
			RETURNING *`,
			this.#now(),
			bookingId,
		);
		if (row === undefined) {
			throw new Error(`booking ${bookingId} is not being pressed`);
		}
		return toBooking(row);
	}

	/**
	 * Moves a booking awaiting a confirmation code to `confirming`, before the code is handed to errand.
	 *
	 * @returns The claimed booking, or `null` if it is not awaiting a code (a code was sent before, or no such
	 *   booking).
	 */
	claimCode(bookingId: string): BookingRecord | null {
		const [row] = this.#run(
			`UPDATE bookings SET status = 'confirming', updated_at = ?
			WHERE booking_id = ? AND status = 'awaiting_code'
			RETURNING *`,
			this.#now(),
			bookingId,
		);
		return row === undefined ? null : toBooking(row);
	}

	/**
	 * Moves a booking in one of {@link CANCELLABLE_STATUSES} to `cancelling`, before errand is asked to drop it.
	 * `pressedAt` is left as it is, since a booked booking's confirmation mail is searched from it.
	 *
	 * @returns The claimed booking and the status it had, or `null` if it is in no such status (or there is no
	 *   such booking).
	 */
	claimCancel(
		bookingId: string,
	): { booking: BookingRecord; from: CancellableStatus } | null {
		const before = this.find(bookingId);
		if (
			before === null ||
			!(CANCELLABLE_STATUSES as readonly BookingStatus[]).includes(
				before.status,
			)
		) {
			return null;
		}
		const [row] = this.#run(
			`UPDATE bookings SET status = 'cancelling', updated_at = ?
			WHERE booking_id = ? AND status = ?
			RETURNING *`,
			this.#now(),
			bookingId,
			before.status,
		);
		return row === undefined
			? null
			: {
					booking: toBooking(row),
					from: before.status as CancellableStatus,
				};
	}

	/**
	 * Puts a booked booking whose cancellation did not go through back to `booked`.
	 *
	 * @throws If the booking is not `cancelling`.
	 */
	restoreBooked(bookingId: string): BookingRecord {
		const [row] = this.#run(
			`UPDATE bookings SET status = 'booked', updated_at = ?
			WHERE booking_id = ? AND status = 'cancelling'
			RETURNING *`,
			this.#now(),
			bookingId,
		);
		if (row === undefined) {
			throw new Error(`booking ${bookingId} is not being cancelled`);
		}
		return toBooking(row);
	}

	/**
	 * Returns the thread's bookings whose outcome on errand may have been lost, the oldest first: those left
	 * `confirming` or `cancelling` for `ageMs` or more, and those `failed` with one of `lostReasons`.
	 *
	 * @param bookingId When given, only that booking is looked at.
	 */
	unsettled(
		ageMs: number,
		lostReasons: readonly string[],
		bookingId?: string,
	): BookingRecord[] {
		const lost =
			lostReasons.length === 0
				? "0"
				: `(status = 'failed' AND reason IN (${lostReasons.map(() => "?").join(", ")}))`;
		return this.#run(
			`SELECT * FROM bookings
			WHERE ((status IN ('confirming', 'cancelling') AND updated_at <= ?) OR ${lost})
				AND (? IS NULL OR booking_id = ?)
			ORDER BY created_at, booking_id`,
			this.#now() - ageMs,
			...lostReasons,
			bookingId ?? null,
			bookingId ?? null,
		).map(toBooking);
	}

	/**
	 * Claims a booking {@link unsettled} returned, before it is moved to where errand says it stands: a `failed`
	 * booking becomes `confirming` again, and a `confirming` or `cancelling` one keeps its status. Either is
	 * stamped anew, so that it is no longer unsettled.
	 *
	 * @returns The claimed booking, or `null` if it changed since `booking` was read (another call claimed it).
	 */
	reclaim(booking: BookingRecord): BookingRecord | null {
		const [row] = this.#run(
			`UPDATE bookings SET status = CASE status WHEN 'failed' THEN 'confirming' ELSE status END, updated_at = ?
			WHERE booking_id = ? AND status = ? AND updated_at = ?
			RETURNING *`,
			this.#now(),
			booking.bookingId,
			booking.status,
			booking.updatedAt,
		);
		return row === undefined ? null : toBooking(row);
	}

	/** Returns the thread's bookings whose status is one of `statuses`, the newest first. */
	inStatus(statuses: readonly BookingStatus[]): BookingRecord[] {
		if (statuses.length === 0) {
			return [];
		}
		return this.#run(
			`SELECT * FROM bookings WHERE status IN (${statuses.map(() => "?").join(", ")})
			ORDER BY created_at DESC, booking_id`,
			...statuses,
		).map(toBooking);
	}

	/**
	 * Records how a claimed booking ended up. A cancelled booking keeps the booking number it had once booked.
	 *
	 * @throws If the booking is not `confirming` or `cancelling`.
	 */
	settle(bookingId: string, settlement: BookingSettlement): BookingRecord {
		const [row] = this.#run(
			`UPDATE bookings SET
				status = ?,
				confirmation_number = CASE ? WHEN 'booked' THEN ? WHEN 'cancelled' THEN confirmation_number END,
				reason = ?,
				handoff_reason = ?,
				handoff_url = ?,
				code_channel = ?,
				code_destination = ?,
				screenshot_url = COALESCE(?, screenshot_url),
				updated_at = ?
			WHERE booking_id = ? AND status IN ('confirming', 'cancelling')
			RETURNING *`,
			settlement.status,
			settlement.status,
			settlement.status === "booked" ? settlement.confirmationNumber : null,
			settlement.status === "failed" || settlement.status === "handed_off"
				? settlement.reason
				: null,
			settlement.status === "handed_off" ? settlement.handoffReason : null,
			settlement.status === "handed_off" ? settlement.url : null,
			settlement.status === "awaiting_code" ? settlement.channel : null,
			settlement.status === "awaiting_code" ? settlement.destination : null,
			settlement.screenshotUrl ?? null,
			this.#now(),
			bookingId,
		);
		if (row === undefined) {
			throw new Error(`booking ${bookingId} is not being pressed`);
		}
		return toBooking(row);
	}

	/**
	 * Records the booking errand prepared again after the slot of `bookingId` changed: the new one awaits approval
	 * on the same card, and `bookingId` becomes `replaced`.
	 *
	 * @returns The new booking.
	 * @throws If `bookingId` is not `confirming`, or `next` is already recorded.
	 */
	replace(
		bookingId: string,
		next: Omit<NewBooking, "requestedBy" | "venue">,
	): BookingRecord {
		const old = this.find(bookingId);
		if (old === null || old.status !== "confirming") {
			throw new Error(`booking ${bookingId} is not being confirmed`);
		}
		const now = this.#now();
		const [inserted] = this.#run(
			`INSERT INTO bookings (booking_id, requested_by_platform, requested_by_user_id, card_message_id, status, venue, details, screenshot_url, notice, created_at, updated_at)
			VALUES (?, ?, ?, ?, 'awaiting_approval', ?, ?, ?, ?, ?, ?)
			RETURNING *`,
			next.bookingId,
			old.requestedBy.platform,
			old.requestedBy.userId,
			old.cardMessageId,
			old.venue,
			JSON.stringify(next.details),
			next.screenshotUrl,
			next.notice ?? null,
			now,
			now,
		);
		this.#run(
			"UPDATE bookings SET status = 'replaced', replaced_by = ?, updated_at = ? WHERE booking_id = ?",
			next.bookingId,
			now,
			bookingId,
		);
		if (inserted === undefined) {
			throw new Error(`booking ${next.bookingId} was not recorded`);
		}
		return toBooking(inserted);
	}

	/**
	 * Records what came of a booked booking's confirmation mail and calendar event.
	 *
	 * @throws If the booking is not `booked`.
	 */
	noteFollowUp(
		bookingId: string,
		followUp: { mail: BookingMailCheck; calendar: BookingCalendarEntry },
	): BookingRecord {
		const { calendar } = followUp;
		const [row] = this.#run(
			`UPDATE bookings SET mail_check = ?, calendar_state = ?, calendar_event_id = ?, calendar_url = ?, updated_at = ?
			WHERE booking_id = ? AND status = 'booked'
			RETURNING *`,
			followUp.mail,
			calendar.state,
			calendar.state === "added" ? calendar.eventId : null,
			calendar.state === "added" ? calendar.url : null,
			this.#now(),
			bookingId,
		);
		if (row === undefined) {
			throw new Error(`booking ${bookingId} is not booked`);
		}
		return toBooking(row);
	}

	#existing(bookingId: string): BookingRecord {
		const booking = this.find(bookingId);
		if (booking === null) {
			throw new Error(`booking ${bookingId} vanished while recorded`);
		}
		return booking;
	}
}

function nullableString(value: SqlValue): string | null {
	return value === null ? null : String(value);
}

function toBooking(row: Row): BookingRecord {
	const calendarState = nullableString(row.calendar_state);
	const handoffReason = nullableString(row.handoff_reason);
	const codeChannel = nullableString(row.code_channel);
	return {
		bookingId: String(row.booking_id),
		requestedBy: {
			platform: String(row.requested_by_platform) as Platform,
			userId: String(row.requested_by_user_id),
		},
		cardMessageId: nullableString(row.card_message_id),
		status: String(row.status) as BookingStatus,
		venue: String(row.venue),
		details: JSON.parse(String(row.details)) as BookingDetails,
		screenshotUrl: nullableString(row.screenshot_url),
		notice: nullableString(row.notice),
		confirmationNumber: nullableString(row.confirmation_number),
		reason: nullableString(row.reason),
		handoff:
			handoffReason === null
				? null
				: {
						reason: handoffReason as HandoffReason,
						url: String(row.handoff_url),
					},
		code:
			codeChannel === null || row.code_destination === null
				? null
				: {
						channel: codeChannel as CodeChannel,
						destination: String(row.code_destination),
					},
		mail: nullableString(row.mail_check) as BookingMailCheck | null,
		calendar:
			calendarState === null
				? null
				: calendarState === "added"
					? {
							state: "added",
							eventId: String(row.calendar_event_id),
							url: nullableString(row.calendar_url),
						}
					: { state: calendarState as "unavailable" | "failed" },
		replacedBy: nullableString(row.replaced_by),
		pressedAt: row.pressed_at === null ? null : Number(row.pressed_at),
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};
}
