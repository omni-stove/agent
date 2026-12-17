import type {
	Booking,
	CancelBookingResult,
	CompleteBookingResult,
	ErrandService,
	ErrandSlotChanged,
	PngBytes,
	PrepareBookingResult,
	Slot,
} from "@agent/errand-contract";
import { LOCALES, type LocaleSource } from "../i18n/locale";
import { mention } from "../questions/card";
import type { ChatUser } from "../types";
import { type BookingActionPayload, wasBooked } from "./card";
import { type BookingWords, bookingWords } from "./messages";
import {
	BOOKING_CHECK_KIND,
	BOOKING_REMINDER_KIND,
	type BookingNoticeScheduler,
	bookingReminderAt,
} from "./reminder";
import type {
	BookingCalendarEntry,
	BookingMailCheck,
	BookingRecord,
	BookingStore,
} from "./store";

/**
 * What came of pressing a booking card's button.
 *
 * - `rejected`: nothing was done: the presser is not the requester, or there is no such booking. `reason` is for
 *   the presser only.
 * - `closed`: the booking is not awaiting approval (the button was pressed before); nothing was done. `booking` is
 *   the one that now holds the card, to redraw it with.
 * - `updated`: the press was carried out; redraw the card with `booking`. `notice`, when set, is for the presser
 *   only.
 *
 * Rejections are returned rather than thrown because the outcome crosses the sub-agent RPC boundary, where error
 * classes are lost.
 */
export type BookingOutcome =
	| { kind: "rejected"; reason: string }
	| { kind: "closed"; booking: BookingRecord }
	| {
			kind: "updated";
			booking: BookingRecord;
			notice: string | null;
			/** Set when a cancellation that stopped midway was undone: the booking is booked again, not newly booked. */
			restored?: true;
	  };

/** A booking {@link BookingDesk.reconcile} changed; `restored` is set when it is booked again after an unfinished cancellation. */
export type ReconciledBooking = BookingRecord & { restored?: true };

/** The part of errand's RPC that {@link BookingDesk} calls. The Service Binding satisfies it. */
export type BookingErrand = Pick<
	ErrandService,
	| "confirmBooking"
	| "submitCode"
	| "cancelBooking"
	| "prepareBooking"
	| "getBooking"
>;

/** What came of deleting a cancelled booking's calendar event; see {@link BookingCancelOutcome}. */
export type BookingCalendarRemoval =
	| "removed"
	| "absent"
	| "unavailable"
	| "failed";

/**
 * What came of {@link BookingDesk.cancel}.
 *
 * - `rejected`: nothing was done: the caller is not the requester, or there is no such booking.
 * - `closed`: the booking is in no status that can be cancelled; nothing was done.
 * - `cancelled`: the booking was dropped (or cancelled on the site, when it was booked). `calendar` tells what
 *   came of its calendar event: `removed`, `absent` (already gone), `unavailable` (no Google link that can write
 *   events), `failed`, or `null` when none had been added.
 * - `kept`: the booked booking could not be cancelled and is still booked. `reason` is for a person to read;
 *   `url`, when set, is the page to cancel it on by hand.
 */
export type BookingCancelOutcome =
	| { kind: "rejected"; reason: string }
	| { kind: "closed"; booking: BookingRecord }
	| {
			kind: "cancelled";
			booking: BookingRecord;
			calendar: BookingCalendarRemoval | null;
	  }
	| {
			kind: "kept";
			booking: BookingRecord;
			reason: string;
			url: string | null;
	  };

/** Keeps errand's screenshots where a card can show them. */
export interface BookingScreenshots {
	/**
	 * Stores the PNG `png` of booking `bookingId`'s page.
	 *
	 * @returns The URL a card's image can load it from.
	 */
	put(bookingId: string, png: PngBytes): Promise<string>;
}

/** The requester's mailboxes, as `bookingMailboxesOver` (./mailbox.ts) searches them. */
export interface BookingMailbox {
	/**
	 * Returns the newest mail from `query.from`, received at or after `query.after`, that contains all of
	 * `query.keywords`; `null` when there is none, or `user` has no mailbox that can be searched.
	 */
	findBookingConfirmation(
		user: ChatUser,
		query: { from: string; after: number; keywords: string[] },
	): Promise<{ messageId: string } | null>;
}

/** The requester's calendar, as `GoogleCalendarEvents` (src/google/calendar-events.ts) writes it. */
export interface BookingCalendar {
	/**
	 * Adds an event to `user`'s primary calendar; `null` when `user` has no Google link that can write events.
	 */
	addEvent(
		user: ChatUser,
		event: {
			title: string;
			start: number;
			end: number;
			location?: string;
			description?: string;
		},
	): Promise<{ id: string; htmlLink?: string } | null>;
	/**
	 * Deletes the event `eventId` from `user`'s primary calendar: `true` when deleted, `false` when it was already
	 * gone, `null` when `user` has no Google link that can write events.
	 */
	deleteEvent(user: ChatUser, eventId: string): Promise<boolean | null>;
}

/** What the requester's links allow of the follow-ups after a booking. */
export interface BookingGoogleGrants {
	/**
	 * Returns whether `user` has a mailbox that can be searched (`mail`) and a Google link with a scope that writes
	 * calendar events (`calendar`).
	 *
	 * @throws When a link cannot be read.
	 */
	grants(user: ChatUser): Promise<{ mail: boolean; calendar: boolean }>;
}

/** What {@link BookingDesk} is built from; the `booking` tool takes the same. */
export interface BookingDeskDeps {
	/** The thread's bookings. */
	store: BookingStore;
	/** The errand Worker's Service Binding. */
	errand: BookingErrand;
	/** Keeps errand's screenshots for the card. */
	screenshots: BookingScreenshots;
	/** The requester's mailboxes (`bookingMailboxesOver`). */
	mailbox: BookingMailbox;
	/** The requester's Google Calendar (`googleCalendarEventsFor`). */
	calendar: BookingCalendar;
	/**
	 * Whether the requester has a mailbox to search and a Google link that writes events, read before the follow-ups
	 * so that a missing one is told apart from a mail not found. Without it both follow-ups are tried, and a missing
	 * one shows as `not_found` and `unavailable`.
	 */
	grants?: BookingGoogleGrants;
	/**
	 * The thread's language, which the notices and reasons it returns, the reasons and notices it stores, and the
	 * calendar event it adds are written in. errand is called in it too, so that the reasons and changes errand
	 * writes are in it.
	 */
	locale: LocaleSource;
	/**
	 * Schedules the reminder of a booked booking for 12:00 JST the day before the visit (`handleBookingReminder`
	 * receives it). Without it, or once that time has passed, no reminder is scheduled.
	 */
	scheduleNotice?: BookingNoticeScheduler;
	/** Unix epoch milliseconds, against which the reminder's time is checked; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * How long a booking is put on the calendar for; sites do not say when a table must be left.
 *
 * @feature booking
 */
export const BOOKING_EVENT_DURATION_MS = 2 * 60 * 60 * 1000;

/**
 * How long a booking may stay `confirming` or `cancelling` before {@link BookingDesk.reconcile} asks errand where it
 * stands, and how long after the claim the check is scheduled. The same as errand's watchdog
 * (`CONFIRMING_WATCHDOG_MS`), after which errand itself takes a confirmation as lost.
 */
export const BOOKING_UNSETTLED_MS = 10 * 60 * 1000;

// Matched against the stored reason, which is written in the thread's language, to find the confirmations lost
// without a column of their own.
const LOST_REASONS: readonly string[] = LOCALES.map(
	(locale) => bookingWords(locale).confirmLost,
);

// The site sends its mail after the booking, but the Worker's clock and the mailbox's may disagree by a little.
const MAIL_CLOCK_SLACK_MS = 10 * 60 * 1000;

// Senders of the sites errand books on, by the booking page's host; others are searched by the page's own domain.
const MAIL_SENDERS: readonly { host: RegExp; from: string }[] = [
	{ host: /(^|\.)tablecheck\.com$/, from: "tablecheck.com" },
];

/**
 * Carries out the presses on a thread's booking cards: 「予約する」 has errand confirm the booking, 「やめる」 has
 * it drop the booking. Only the requester may press, and a booking is pressed once: the first press claims it in
 * the thread's SQLite before errand is called, so a second press, also one arriving at the same time, confirms
 * nothing.
 *
 * When the slot changed since the card was posted, nothing is submitted: errand prepares the nearest free slot
 * again and the same card asks for approval of that. Once booked, the requester's mailboxes are searched for the
 * site's confirmation mail and the booking is put on their Google Calendar; neither undoes the booking when it
 * fails, and each is skipped (`unavailable`) when the requester has no mailbox to search, or their Google link lacks
 * the scope that writes events. A reminder for the
 * day before the visit is scheduled too, when the desk was given `scheduleNotice`.
 *
 * It also hands errand the confirmation code the requester replied in the thread ({@link submitCode}) and
 * cancels a booking on the requester's word ({@link cancel}), claiming the booking the same way first.
 *
 * Each claim schedules a check for {@link BOOKING_UNSETTLED_MS} later, when the desk was given `scheduleNotice`; it,
 * a press and a cancel first match a booking whose outcome on errand may have been lost to errand's state
 * ({@link reconcile}).
 *
 * @feature booking
 */
export class BookingDesk {
	readonly #store: BookingStore;
	readonly #errand: BookingErrand;
	readonly #screenshots: BookingScreenshots;
	readonly #mailbox: BookingMailbox;
	readonly #calendar: BookingCalendar;
	readonly #grants: BookingGoogleGrants | null;
	readonly #locale: LocaleSource;
	readonly #scheduleNotice: BookingNoticeScheduler | null;
	readonly #now: () => number;

	/** @param deps See {@link BookingDeskDeps}. */
	constructor(deps: BookingDeskDeps) {
		this.#store = deps.store;
		this.#errand = deps.errand;
		this.#screenshots = deps.screenshots;
		this.#mailbox = deps.mailbox;
		this.#calendar = deps.calendar;
		this.#grants = deps.grants ?? null;
		this.#locale = deps.locale;
		this.#scheduleNotice = deps.scheduleNotice ?? null;
		this.#now = deps.now ?? Date.now;
	}

	// Read at each use rather than once, since a desk may be built before the thread's language is decided.
	#words(): BookingWords {
		return bookingWords(this.#locale());
	}

	/** Remembers `messageId` as the card of booking `bookingId`. */
	rememberCard(bookingId: string, messageId: string): void {
		this.#store.rememberCard(bookingId, messageId);
	}

	/**
	 * Does what a booking card's button asks for (see {@link BookingActionPayload}) on behalf of `user`.
	 *
	 * @throws Only for a fault of the thread's storage; errand's and Google's failures end up on the card.
	 */
	async press(
		payload: BookingActionPayload,
		user: ChatUser,
	): Promise<BookingOutcome> {
		const words = this.#words();
		const booking = this.#store.find(payload.bookingId);
		if (booking === null) {
			return { kind: "rejected", reason: words.notInThread };
		}
		if (!isRequester(booking, user)) {
			return {
				kind: "rejected",
				reason: words.onlyRequesterDecides(mention(booking.requestedBy)),
			};
		}
		const reconciled = await this.#reconcile(booking.bookingId);
		if (reconciled !== null) {
			return reconciled;
		}
		const claimed = this.#store.claim(
			booking.bookingId,
			payload.kind === "confirm" ? "confirming" : "cancelling",
		);
		if (claimed === null) {
			return {
				kind: "closed",
				booking: this.#store.current(booking.bookingId) ?? booking,
			};
		}
		await this.#scheduleCheck(claimed.bookingId);
		return payload.kind === "confirm"
			? this.#confirm(claimed)
			: this.#abort(claimed);
	}

	/**
	 * Hands errand the confirmation code `code` that `user` replied for booking `bookingId`, and records how the
	 * booking went on, as a press of 「予約する」 does. errand is not called unless the booking is awaiting a code.
	 *
	 * @returns `rejected` when `user` is not the requester or there is no such booking; `closed` when the booking
	 *   is not awaiting a code; otherwise `updated`, whose `notice` says the code was not accepted when the site
	 *   asks for one again.
	 * @throws Only for a fault of the thread's storage.
	 */
	async submitCode(
		bookingId: string,
		code: string,
		user: ChatUser,
	): Promise<BookingOutcome> {
		const words = this.#words();
		const booking = this.#store.find(bookingId);
		if (booking === null) {
			return { kind: "rejected", reason: words.notInThread };
		}
		if (!isRequester(booking, user)) {
			return {
				kind: "rejected",
				reason: words.onlyRequesterSendsCode(mention(booking.requestedBy)),
			};
		}
		const claimed = this.#store.claimCode(bookingId);
		if (claimed === null) {
			return { kind: "closed", booking };
		}
		await this.#scheduleCheck(bookingId);
		let result: CompleteBookingResult;
		try {
			result = await this.#errand.submitCode(bookingId, code, this.#locale());
		} catch (error) {
			return this.#afterLostConfirm(claimed, error);
		}
		const outcome = await this.#complete(claimed, result);
		return result.kind === "needs_code" && outcome.kind === "updated"
			? { ...outcome, notice: this.#words().codeNotAccepted }
			: outcome;
	}

	/**
	 * Cancels booking `bookingId` on behalf of `user`. A booking not yet booked is dropped as 「やめる」 drops it;
	 * a booked one is cancelled on the site, and once that went through, its event is deleted from the
	 * requester's calendar. A booked booking stays booked when the site did not cancel it.
	 *
	 * @throws Only for a fault of the thread's storage; errand's and Google's failures are in the outcome.
	 */
	async cancel(
		bookingId: string,
		user: ChatUser,
	): Promise<BookingCancelOutcome> {
		const words = this.#words();
		const booking = this.#store.find(bookingId);
		if (booking === null) {
			return { kind: "rejected", reason: words.notInThread };
		}
		if (!isRequester(booking, user)) {
			return {
				kind: "rejected",
				reason: words.onlyRequesterCancels(mention(booking.requestedBy)),
			};
		}
		await this.#reconcile(bookingId);
		const target = this.#store.current(bookingId) ?? booking;
		const claimed = this.#store.claimCancel(target.bookingId);
		if (claimed === null) {
			return { kind: "closed", booking: target };
		}
		await this.#scheduleCheck(target.bookingId);
		if (claimed.from !== "booked") {
			return {
				kind: "cancelled",
				booking: await this.#drop(claimed.booking),
				calendar: null,
			};
		}
		return this.#cancelBooked(claimed.booking);
	}

	async #cancelBooked(booking: BookingRecord): Promise<BookingCancelOutcome> {
		const id = booking.bookingId;
		const words = this.#words();
		let result: CancelBookingResult;
		try {
			result = await this.#errand.cancelBooking(id, this.#locale());
		} catch (error) {
			// The call may have failed after the site cancelled it, so errand is asked where the booking stands
			// rather than telling the requester it is still booked.
			console.error(`cancelling booked booking ${id} failed`, error);
			let known: Booking | null = null;
			try {
				known = await this.#errand.getBooking(id);
			} catch (lookup) {
				console.error(
					`reading booking ${id} after a failed cancel failed`,
					lookup,
				);
			}
			if (known?.status !== "cancelled") {
				return {
					kind: "kept",
					booking: this.#store.restoreBooked(id),
					reason: words.cancelLost,
					url: null,
				};
			}
			result = { kind: "ok", booking: known, screenshot: null };
		}
		if (result.kind === "unchanged" && result.booking.status === "cancelled") {
			result = { kind: "ok", booking: result.booking, screenshot: null };
		}
		switch (result.kind) {
			case "ok": {
				const cancelled = this.#store.settle(id, {
					status: "cancelled",
					screenshotUrl: await this.#screenshot(id, result.screenshot),
				});
				return {
					kind: "cancelled",
					booking: cancelled,
					calendar: await this.#removeFromCalendar(cancelled),
				};
			}
			case "handoff":
				return {
					kind: "kept",
					booking: this.#store.restoreBooked(id),
					reason: words.cancelHandedOff(words.handoffReason[result.reason]),
					url: result.url,
				};
			case "unchanged":
				return {
					kind: "kept",
					booking: this.#store.restoreBooked(id),
					reason: words.cancelBusy,
					url: null,
				};
			case "failed":
				return {
					kind: "kept",
					booking: this.#store.restoreBooked(id),
					reason: result.reason,
					url: null,
				};
		}
	}

	async #removeFromCalendar(
		booking: BookingRecord,
	): Promise<BookingCalendarRemoval | null> {
		const { calendar } = booking;
		if (calendar?.state !== "added") {
			return null;
		}
		try {
			const deleted = await this.#calendar.deleteEvent(
				booking.requestedBy,
				calendar.eventId,
			);
			if (deleted === null) {
				return "unavailable";
			}
			return deleted ? "removed" : "absent";
		} catch (error) {
			console.error(
				`deleting the calendar event of booking ${booking.bookingId} failed`,
				error,
			);
			return "failed";
		}
	}

	async #confirm(booking: BookingRecord): Promise<BookingOutcome> {
		let result: CompleteBookingResult;
		try {
			result = await this.#errand.confirmBooking(
				booking.bookingId,
				this.#locale(),
			);
		} catch (error) {
			return this.#afterLostConfirm(booking, error);
		}
		return this.#complete(booking, result);
	}

	/** Records what errand answered to `confirmBooking` or `submitCode` for the `confirming` `booking`. */
	async #complete(
		booking: BookingRecord,
		result: CompleteBookingResult,
	): Promise<BookingOutcome> {
		const id = booking.bookingId;
		switch (result.kind) {
			case "ok":
				return this.#booked(
					booking,
					result.booking,
					await this.#screenshot(id, result.screenshot),
				);
			case "needs_code":
				return updated(
					this.#store.settle(id, {
						status: "awaiting_code",
						channel: result.channel,
						destination: result.destination,
						screenshotUrl: await this.#screenshot(id, result.screenshot),
					}),
				);
			case "slot_changed":
				return this.#rebook(booking, result);
			case "unchanged":
				// errand is still confirming only while another operation runs; any other state is settled here, or the
				// card would stay `confirming` for good.
				if (result.booking.status === "confirming") {
					return updated(this.#store.current(id) ?? booking);
				}
				return this.#follow(booking, result.booking);
			case "handoff":
				return updated(
					this.#store.settle(id, {
						status: "handed_off",
						handoffReason: result.reason,
						url: result.url,
						reason: result.booking?.reason ?? null,
						screenshotUrl: await this.#screenshot(id, result.screenshot),
					}),
				);
			case "failed":
				return updated(
					this.#store.settle(id, {
						status: "failed",
						reason: result.reason,
						screenshotUrl: await this.#screenshot(id, result.screenshot),
					}),
				);
		}
	}

	/** Moves the `confirming` `booking` to `known`, errand's booking in a status other than `confirming`. */
	async #follow(
		booking: BookingRecord,
		known: Booking,
	): Promise<BookingOutcome> {
		const id = booking.bookingId;
		if (known.status === "cancelled") {
			return updated(this.#store.settle(id, { status: "cancelled" }));
		}
		// Booking carries no handoff reason, so a handed-off booking is settled as failed with errand's own reason.
		if (known.status === "failed" || known.status === "handed_off") {
			return updated(
				this.#store.settle(id, {
					status: "failed",
					reason: known.reason ?? this.#words().notCompleted,
					screenshotUrl: null,
				}),
			);
		}
		return this.#settleKnown(booking, known);
	}

	/**
	 * Matches booking `bookingId` (or the booking that took over its card) to where errand says it stands, when its
	 * outcome may have been lost: it has been `confirming` or `cancelling` for {@link BOOKING_UNSETTLED_MS} or more
	 * (the thread's Agent was evicted while errand worked), or it failed because errand's answer to a confirmation
	 * was lost. A booking errand has booked is settled as booked with its booking number, and gets the reminder and
	 * the follow-ups a press would have given it. Nothing is done while errand is still confirming it, or cannot be
	 * reached. Called when the booking's check scheduled at its claim wakes up.
	 *
	 * @returns The booking that now holds the card, to redraw it with; `null` when nothing was changed.
	 * @throws Only for a fault of the thread's storage.
	 */
	async reconcile(bookingId: string): Promise<ReconciledBooking | null> {
		const outcome = await this.#reconcile(bookingId);
		if (outcome?.kind !== "updated") {
			return null;
		}
		return outcome.restored === true
			? { ...outcome.booking, restored: true }
			: outcome.booking;
	}

	/**
	 * Does {@link reconcile} for every booking of the thread whose outcome may have been lost. Called before the
	 * thread's bookings are listed.
	 *
	 * @returns The bookings that now hold the cards of those changed, to redraw them with.
	 * @throws Only for a fault of the thread's storage.
	 */
	async reconcileAll(): Promise<ReconciledBooking[]> {
		const changed: ReconciledBooking[] = [];
		for (const booking of this.#store.unsettled(
			BOOKING_UNSETTLED_MS,
			LOST_REASONS,
		)) {
			const settled = await this.reconcile(booking.bookingId);
			if (settled !== null) {
				changed.push(settled);
			}
		}
		return changed;
	}

	async #reconcile(bookingId: string): Promise<BookingOutcome | null> {
		const current = this.#store.current(bookingId);
		if (current === null) {
			return null;
		}
		const [unsettled] = this.#store.unsettled(
			BOOKING_UNSETTLED_MS,
			LOST_REASONS,
			current.bookingId,
		);
		if (unsettled === undefined) {
			return null;
		}
		let known: Booking | null;
		try {
			known = await this.#errand.getBooking(unsettled.bookingId);
		} catch (error) {
			console.error(
				`reading booking ${unsettled.bookingId} to reconcile it failed`,
				error,
			);
			return null;
		}
		if (known?.status === "confirming") {
			return null;
		}
		// Claimed only after errand answered, so that a booking errand is still working on stays as it was.
		const claimed = this.#store.reclaim(unsettled);
		if (claimed === null) {
			return null;
		}
		if (claimed.status === "cancelling") {
			return this.#reconcileCancel(claimed, known);
		}
		if (known === null) {
			return updated(
				this.#store.settle(claimed.bookingId, {
					status: "failed",
					reason: this.#words().notCompleted,
					screenshotUrl: null,
				}),
			);
		}
		return this.#follow(claimed, known);
	}

	// errand has no cancelling status: a booked booking stays booked on errand until the site cancelled it, so a
	// booking still booked there after this long is taken as not cancelled.
	async #reconcileCancel(
		booking: BookingRecord,
		known: Booking | null,
	): Promise<BookingOutcome> {
		const id = booking.bookingId;
		if (known?.status === "cancelled") {
			const cancelled = this.#store.settle(id, { status: "cancelled" });
			await this.#removeFromCalendar(cancelled);
			return updated(cancelled);
		}
		if (wasBooked(booking)) {
			return {
				kind: "updated",
				booking: this.#store.restoreBooked(id),
				notice: null,
				restored: true,
			};
		}
		if (known?.status === "booked") {
			return this.#booked(booking, known, null);
		}
		return updated(await this.#drop(booking));
	}

	// The check only helps a booking whose outcome was lost; failing to schedule it must not stop the press.
	async #scheduleCheck(bookingId: string): Promise<void> {
		if (this.#scheduleNotice === null) {
			return;
		}
		try {
			await this.#scheduleNotice(new Date(this.#now() + BOOKING_UNSETTLED_MS), {
				kind: BOOKING_CHECK_KIND,
				bookingId,
			});
		} catch (error) {
			console.error(
				`scheduling the check of booking ${bookingId} failed`,
				error,
			);
		}
	}

	// The call may have failed after errand pressed the site's button, so pressing again could book twice. errand
	// is asked where the booking stands.
	async #afterLostConfirm(
		booking: BookingRecord,
		error: unknown,
	): Promise<BookingOutcome> {
		console.error(`confirming booking ${booking.bookingId} failed`, error);
		let known: Booking | null = null;
		try {
			known = await this.#errand.getBooking(booking.bookingId);
		} catch (lookup) {
			console.error(
				`reading booking ${booking.bookingId} after a failed confirm failed`,
				lookup,
			);
		}
		return this.#settleKnown(booking, known);
	}

	/** Moves the `confirming` `booking` to where errand says it stands; `known` is null when that is unknown. */
	async #settleKnown(
		booking: BookingRecord,
		known: Booking | null,
	): Promise<BookingOutcome> {
		// A booking errand stopped on `slot_changed` stays `prepared` and must not be confirmed again, so it is
		// dropped and prepared anew like in #rebook.
		if (known?.status === "prepared") {
			await this.#cancelQuietly(booking.bookingId);
			return this.#prepareAgain(
				booking,
				booking.details,
				null,
				this.#words().connectionLost,
				null,
			);
		}
		if (known?.status === "booked") {
			return this.#booked(booking, known, null);
		}
		if (known?.status === "awaiting_code") {
			return updated(
				this.#store.settle(booking.bookingId, {
					status: "awaiting_code",
					channel: null,
					destination: null,
					screenshotUrl: null,
				}),
			);
		}
		return updated(
			this.#store.settle(booking.bookingId, {
				status: "failed",
				reason: this.#words().confirmLost,
				screenshotUrl: null,
			}),
		);
	}

	async #booked(
		booking: BookingRecord,
		confirmed: Booking,
		screenshotUrl: string | null,
	): Promise<BookingOutcome> {
		const booked = this.#store.settle(booking.bookingId, {
			status: "booked",
			confirmationNumber: confirmed.confirmationNumber,
			screenshotUrl,
		});
		await this.#scheduleReminder(booked);
		const granted = await this.#granted(booked);
		const mail: BookingMailCheck = granted.mail
			? await this.#checkMail(booked)
			: "unavailable";
		const calendar: BookingCalendarEntry = granted.calendar
			? await this.#addToCalendar(booked)
			: { state: "unavailable" };
		return updated(
			this.#store.noteFollowUp(booked.bookingId, { mail, calendar }),
		);
	}

	// The reminder only helps; failing to schedule it must not undo or hide a booking the site has confirmed.
	async #scheduleReminder(booking: BookingRecord): Promise<void> {
		if (this.#scheduleNotice === null) {
			return;
		}
		const at = bookingReminderAt(booking.details.startsAt);
		if (at === null || at <= this.#now()) {
			return;
		}
		try {
			await this.#scheduleNotice(new Date(at), {
				kind: BOOKING_REMINDER_KIND,
				bookingId: booking.bookingId,
			});
		} catch (error) {
			console.error(
				`scheduling the reminder of booking ${booking.bookingId} failed`,
				error,
			);
		}
	}

	// A link that cannot be read is left to the mailbox and the calendar, which fail on it in their own way.
	async #granted(
		booking: BookingRecord,
	): Promise<{ mail: boolean; calendar: boolean }> {
		if (this.#grants === null) {
			return { mail: true, calendar: true };
		}
		try {
			return await this.#grants.grants(booking.requestedBy);
		} catch (error) {
			console.error(
				`reading the links for the follow-ups of booking ${booking.bookingId} failed`,
				error,
			);
			return { mail: true, calendar: true };
		}
	}

	// errand allows no confirm of a changed booking, so it is dropped and the nearest free slot is prepared anew
	// for the requester to approve on the same card.
	async #rebook(
		booking: BookingRecord,
		changed: ErrandSlotChanged,
	): Promise<BookingOutcome> {
		const id = booking.bookingId;
		const screenshotUrl = await this.#screenshot(id, changed.screenshot);
		await this.#cancelQuietly(id);
		const slot = nearestSlot(booking.details.startsAt, changed.alternatives);
		if (slot === null) {
			return updated(
				this.#store.settle(id, {
					status: "failed",
					reason: this.#words().noSlotSameDay(changed.change),
					screenshotUrl,
				}),
			);
		}
		return this.#prepareAgain(
			booking,
			{ ...booking.details, startsAt: slot.startsAt },
			slot.seatType,
			changed.change,
			screenshotUrl,
		);
	}

	/**
	 * Prepares `details` with errand in place of the dropped `booking` and redraws the same card with the new
	 * booking awaiting approval; `seatType` and `change` go into the card's notice. Settles the dropped booking as
	 * failed when errand cannot prepare it again. Used by #rebook and #afterLostConfirm.
	 */
	async #prepareAgain(
		booking: BookingRecord,
		details: BookingRecord["details"],
		seatType: string | null,
		change: string,
		screenshotUrl: string | null,
	): Promise<BookingOutcome> {
		const id = booking.bookingId;
		const words = this.#words();
		let prepared: PrepareBookingResult;
		try {
			prepared = await this.#errand.prepareBooking(details, this.#locale());
		} catch (error) {
			console.error(`preparing booking ${id} again failed`, error);
			return updated(
				this.#store.settle(id, {
					status: "failed",
					reason: words.rebookFailed(change),
					screenshotUrl,
				}),
			);
		}
		switch (prepared.kind) {
			case "ok": {
				const next = this.#store.replace(id, {
					bookingId: prepared.booking.id,
					details: prepared.booking.details,
					screenshotUrl: await this.#screenshot(
						prepared.booking.id,
						prepared.screenshot,
					),
					notice:
						seatType === null
							? change
							: words.changedWithSeat(change, seatType),
				});
				return updated(next);
			}
			case "slot_changed":
				await this.#cancelQuietly(prepared.booking.id);
				return updated(
					this.#store.settle(id, {
						status: "failed",
						reason: words.changedAgain(change, prepared.change),
						screenshotUrl,
					}),
				);
			case "handoff":
				return updated(
					this.#store.settle(id, {
						status: "handed_off",
						handoffReason: prepared.reason,
						url: prepared.url,
						reason: change,
						screenshotUrl:
							prepared.screenshot === null
								? screenshotUrl
								: await this.#screenshot(id, prepared.screenshot),
					}),
				);
			case "failed":
				return updated(
					this.#store.settle(id, {
						status: "failed",
						reason: words.rebookFailedBecause(change, prepared.reason),
						screenshotUrl,
					}),
				);
		}
	}

	async #abort(booking: BookingRecord): Promise<BookingOutcome> {
		return updated(await this.#drop(booking));
	}

	// A booking not booked is confirmed only through a press or a code, both of which need it awaiting in the
	// thread; so it is ended in the thread even when errand could not drop it.
	async #drop(booking: BookingRecord): Promise<BookingRecord> {
		await this.#cancelQuietly(booking.bookingId);
		return this.#store.settle(booking.bookingId, { status: "cancelled" });
	}

	async #cancelQuietly(bookingId: string): Promise<void> {
		try {
			const result = await this.#errand.cancelBooking(
				bookingId,
				this.#locale(),
			);
			if (result.kind !== "ok") {
				console.warn(
					`errand did not cancel booking ${bookingId}: ${result.kind}`,
				);
			}
		} catch (error) {
			console.error(`cancelling booking ${bookingId} failed`, error);
		}
	}

	// A screenshot only illustrates the card; failing to keep one must not leave the booking claimed for ever.
	async #screenshot(
		bookingId: string,
		png: PngBytes | null,
	): Promise<string | null> {
		if (png === null) {
			return null;
		}
		try {
			return await this.#screenshots.put(bookingId, png);
		} catch (error) {
			console.error(`keeping the screenshot of ${bookingId} failed`, error);
			return null;
		}
	}

	async #checkMail(booking: BookingRecord): Promise<BookingMailCheck> {
		const pressedAt = booking.pressedAt ?? booking.updatedAt;
		try {
			const found = await this.#mailbox.findBookingConfirmation(
				booking.requestedBy,
				{
					from: mailSender(booking.details.storeUrl),
					after: pressedAt - MAIL_CLOCK_SLACK_MS,
					keywords: [booking.confirmationNumber ?? booking.venue],
				},
			);
			return found === null ? "not_found" : "matched";
		} catch (error) {
			console.error(
				`searching the confirmation mail of ${booking.bookingId} failed`,
				error,
			);
			return "failed";
		}
	}

	async #addToCalendar(booking: BookingRecord): Promise<BookingCalendarEntry> {
		const { details } = booking;
		const words = this.#words();
		const party = words.partySize(details.partySize);
		const start = Date.parse(details.startsAt);
		const description = [
			booking.confirmationNumber === null
				? null
				: words.bookingNumber(booking.confirmationNumber),
			words.eventPartyAndName(party, details.name),
			details.requests === null || details.requests.trim() === ""
				? null
				: words.eventRequests(details.requests),
			details.storeUrl,
		].filter((line) => line !== null);
		try {
			const added = await this.#calendar.addEvent(booking.requestedBy, {
				title: words.eventTitle(booking.venue, party),
				start,
				end: start + BOOKING_EVENT_DURATION_MS,
				location: booking.venue,
				description: description.join("\n"),
			});
			return added === null
				? { state: "unavailable" }
				: { state: "added", eventId: added.id, url: added.htmlLink ?? null };
		} catch (error) {
			console.error(
				`adding booking ${booking.bookingId} to the calendar failed`,
				error,
			);
			return { state: "failed" };
		}
	}
}

/**
 * Returns the slot whose start is nearest to `startsAt`, the earlier one on a tie; `null` when there is none.
 * Slots whose start cannot be read are left out.
 */
export function nearestSlot(startsAt: string, slots: Slot[]): Slot | null {
	const wanted = Date.parse(startsAt);
	let best: { slot: Slot; distance: number; at: number } | null = null;
	for (const slot of slots) {
		const at = Date.parse(slot.startsAt);
		if (!Number.isFinite(at)) {
			continue;
		}
		const distance = Number.isFinite(wanted) ? Math.abs(at - wanted) : 0;
		if (
			best === null ||
			distance < best.distance ||
			(distance === best.distance && at < best.at)
		) {
			best = { slot, distance, at };
		}
	}
	return best?.slot ?? null;
}

/** Returns the sender to search the confirmation mail of a booking on `storeUrl` from. */
export function mailSender(storeUrl: string): string {
	let host: string;
	try {
		host = new URL(storeUrl).hostname.toLowerCase();
	} catch {
		return storeUrl;
	}
	return (
		MAIL_SENDERS.find((sender) => sender.host.test(host))?.from ??
		host.replace(/^www\./, "")
	);
}

/** Whether `user` is the one who asked for `booking`. */
export function isRequester(booking: BookingRecord, user: ChatUser): boolean {
	return (
		booking.requestedBy.platform === user.platform &&
		booking.requestedBy.userId === user.userId
	);
}

function updated(
	booking: BookingRecord,
	notice: string | null = null,
): BookingOutcome {
	return { kind: "updated", booking, notice };
}
