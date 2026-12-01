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
 * - `not_found`: no such mail was found, or the requester has no Google link that can search mail; Gmail's reader
 *   answers the same for both.
 * - `failed`: the search failed.
 */
export type BookingMailCheck = "matched" | "not_found" | "failed";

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
 * The statements that create the thread's `bookings` table. They are to be appended as one version to the thread
 * schema's migrations (src/agents/thread-schema.ts); until then tests run them on a migrated database.
 *
 * One row per booking errand prepared in the thread: errand's booking ID, who asked, the card's message ID, the
 * status (see {@link BookingStatus}), what is shown on the card, and what came of the confirmation mail and the
 * calendar once booked.
 */
export const BOOKINGS_SCHEMA: readonly string[] = [
	`CREATE TABLE bookings (
		booking_id TEXT PRIMARY KEY CHECK (booking_id <> ''),
		requested_by_platform TEXT NOT NULL CHECK (requested_by_platform <> ''),
		requested_by_user_id TEXT NOT NULL CHECK (requested_by_user_id <> ''),
		card_message_id TEXT CHECK (card_message_id IS NULL OR card_message_id <> ''),
		status TEXT NOT NULL CHECK (status IN ('awaiting_approval', 'confirming', 'cancelling', 'awaiting_code', 'booked', 'handed_off', 'failed', 'cancelled', 'replaced')),
		venue TEXT NOT NULL CHECK (venue <> ''),
		details TEXT NOT NULL CHECK (json_valid(details) AND json_type(details) = 'object'),
		screenshot_url TEXT,
		notice TEXT,
		confirmation_number TEXT,
		reason TEXT,
		handoff_reason TEXT CHECK (handoff_reason IS NULL OR handoff_reason IN ('captcha', 'payment', 'login', 'phone_only', 'unsupported_site')),
		handoff_url TEXT,
		code_channel TEXT CHECK (code_channel IS NULL OR code_channel IN ('sms', 'email')),
		code_destination TEXT,
		mail_check TEXT CHECK (mail_check IS NULL OR mail_check IN ('matched', 'not_found', 'failed')),
		calendar_state TEXT CHECK (calendar_state IS NULL OR calendar_state IN ('added', 'unavailable', 'failed')),
		calendar_event_id TEXT,
		calendar_url TEXT,
		replaced_by TEXT REFERENCES bookings (booking_id),
		pressed_at INTEGER,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		CHECK (status <> 'handed_off' OR (handoff_reason IS NOT NULL AND handoff_url IS NOT NULL)),
		CHECK ((code_channel IS NULL) = (code_destination IS NULL)),
		CHECK (status <> 'failed' OR reason IS NOT NULL),
		CHECK ((status = 'replaced') = (replaced_by IS NOT NULL)),
		CHECK ((calendar_state = 'added') = (calendar_event_id IS NOT NULL))
	)`,
];

/**
 * The thread's bookings, over its SQLite.
 *
 * Every method runs synchronously, so a caller that claims a booking and then calls errand sees no other event of
 * the thread in between: of two presses arriving together, only the first claims it. Build one over the thread
 * Agent's storage; tests over node:sqlite.
 */
export class BookingStore {
	readonly #run: SqlRun;
	readonly #now: () => number;

	/**
	 * @param run Executes one statement; see {@link SqlRun}. {@link BOOKINGS_SCHEMA} must already have been run.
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
