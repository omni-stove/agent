import type {
	Booking,
	CompleteBookingResult,
	ErrandService,
	ErrandSlotChanged,
	PngBytes,
	PrepareBookingResult,
	Slot,
} from "@agent/errand-contract";
import { mention } from "../questions/card";
import type { ChatUser } from "../types";
import type { BookingActionPayload } from "./card";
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
	| { kind: "updated"; booking: BookingRecord; notice: string | null };

/** The part of errand's RPC that {@link BookingDesk} calls. The Service Binding satisfies it. */
export type BookingErrand = Pick<
	ErrandService,
	"confirmBooking" | "cancelBooking" | "prepareBooking" | "getBooking"
>;

/** Keeps errand's screenshots where a card can show them. */
export interface BookingScreenshots {
	/**
	 * Stores the PNG `png` of booking `bookingId`'s page.
	 *
	 * @returns The URL a card's image can load it from.
	 */
	put(bookingId: string, png: PngBytes): Promise<string>;
}

/** The requester's mailbox, as `GoogleGmail` (src/google/gmail.ts) searches it. */
export interface BookingMailbox {
	/**
	 * Returns the newest mail from `query.from`, received at or after `query.after`, that contains all of
	 * `query.keywords`; `null` when there is none, or `user` has no Google link that can search mail.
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
}

/** How long a booking is put on the calendar for; sites do not say when a table must be left. */
export const BOOKING_EVENT_DURATION_MS = 2 * 60 * 60 * 1000;

// The site sends its mail after the booking, but the Worker's clock and Gmail's may disagree by a little.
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
 * again and the same card asks for approval of that. Once booked, the requester's Gmail is searched for the
 * site's confirmation mail and the booking is put on their Google Calendar; neither undoes the booking when it
 * fails.
 */
export class BookingDesk {
	readonly #store: BookingStore;
	readonly #errand: BookingErrand;
	readonly #screenshots: BookingScreenshots;
	readonly #mailbox: BookingMailbox;
	readonly #calendar: BookingCalendar;

	/**
	 * @param deps `store` holds the thread's bookings; `errand` is the errand Worker's Service Binding;
	 *   `screenshots` keeps errand's screenshots for the card; `mailbox` and `calendar` are the requester's Gmail
	 *   and Google Calendar (`googleGmailFor` and `googleCalendarEventsFor`).
	 */
	constructor(deps: {
		store: BookingStore;
		errand: BookingErrand;
		screenshots: BookingScreenshots;
		mailbox: BookingMailbox;
		calendar: BookingCalendar;
	}) {
		this.#store = deps.store;
		this.#errand = deps.errand;
		this.#screenshots = deps.screenshots;
		this.#mailbox = deps.mailbox;
		this.#calendar = deps.calendar;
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
		const booking = this.#store.find(payload.bookingId);
		if (booking === null) {
			return { kind: "rejected", reason: "この予約はこのスレッドにありません" };
		}
		if (
			booking.requestedBy.platform !== user.platform ||
			booking.requestedBy.userId !== user.userId
		) {
			return {
				kind: "rejected",
				reason: `この予約を決められるのは、依頼した ${mention(booking.requestedBy)} だけです`,
			};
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
		return payload.kind === "confirm"
			? this.#confirm(claimed)
			: this.#abort(claimed);
	}

	async #confirm(booking: BookingRecord): Promise<BookingOutcome> {
		const id = booking.bookingId;
		let result: CompleteBookingResult;
		try {
			result = await this.#errand.confirmBooking(id);
		} catch (error) {
			return this.#afterLostConfirm(booking, error);
		}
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
				return updated(this.#store.current(id) ?? booking);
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
		// A booking errand stopped on `slot_changed` stays `prepared` and must not be confirmed again, so it is
		// dropped and prepared anew like in #rebook.
		if (known?.status === "prepared") {
			await this.#cancelQuietly(booking.bookingId);
			return this.#prepareAgain(
				booking,
				booking.details,
				null,
				"予約サイトとのやり取りが途中で切れました",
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
				reason:
					"予約サイトとのやり取りが途中で切れ、予約できたかどうか分かりません。予約サイトか確認メールで確かめてください",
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
		const mail = await this.#checkMail(booked);
		const calendar = await this.#addToCalendar(booked);
		return updated(
			this.#store.noteFollowUp(booked.bookingId, { mail, calendar }),
		);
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
					reason: `${changed.change}。同じ日に空いている枠が見つからなかったため、予約していません`,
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
		const changed = { change };
		const slot = { seatType };
		let prepared: PrepareBookingResult;
		try {
			prepared = await this.#errand.prepareBooking(details);
		} catch (error) {
			console.error(`preparing booking ${id} again failed`, error);
			return updated(
				this.#store.settle(id, {
					status: "failed",
					reason: `${changed.change}。新しい枠で予約をやり直せませんでした`,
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
						slot.seatType === null
							? changed.change
							: `${changed.change}（新しい枠の席: ${slot.seatType}）`,
				});
				return updated(next);
			}
			case "slot_changed":
				await this.#cancelQuietly(prepared.booking.id);
				return updated(
					this.#store.settle(id, {
						status: "failed",
						reason: `${changed.change}。空きが続けて変わったため、予約していません: ${prepared.change}`,
						screenshotUrl,
					}),
				);
			case "handoff":
				return updated(
					this.#store.settle(id, {
						status: "handed_off",
						handoffReason: prepared.reason,
						url: prepared.url,
						reason: changed.change,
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
						reason: `${changed.change}。新しい枠で予約をやり直せませんでした: ${prepared.reason}`,
						screenshotUrl,
					}),
				);
		}
	}

	// A booking not confirmed is never confirmed later, since only a press confirms it; so 「やめる」 ends it in the
	// thread even when errand could not drop it.
	async #abort(booking: BookingRecord): Promise<BookingOutcome> {
		await this.#cancelQuietly(booking.bookingId);
		return updated(
			this.#store.settle(booking.bookingId, { status: "cancelled" }),
		);
	}

	async #cancelQuietly(bookingId: string): Promise<void> {
		try {
			const result = await this.#errand.cancelBooking(bookingId);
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
		const start = Date.parse(details.startsAt);
		const description = [
			booking.confirmationNumber === null
				? null
				: `予約番号: ${booking.confirmationNumber}`,
			`${details.partySize}名・${details.name}`,
			details.requests === null || details.requests.trim() === ""
				? null
				: `要望: ${details.requests}`,
			details.storeUrl,
		].filter((line) => line !== null);
		try {
			const added = await this.#calendar.addEvent(booking.requestedBy, {
				title: `${booking.venue}（${details.partySize}名）`,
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

function updated(
	booking: BookingRecord,
	notice: string | null = null,
): BookingOutcome {
	return { kind: "updated", booking, notice };
}
