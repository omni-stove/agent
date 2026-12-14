import type {
	Booking,
	BookingDetails,
	BookingStatus,
	CancelBookingResult,
	CompleteBookingResult,
	ErrandFailed,
	ErrandHandoff,
	ErrandLocale,
	ErrandUnchanged,
	PngBytes,
	PrepareBookingResult,
} from "@agent/errand-contract";
import type { BrowserLauncher, BrowserSession } from "./browser";
import {
	capture,
	captureQuietly,
	closeQuietly,
	closeRemoteQuietly,
	describeError,
} from "./capture";
import { DEFAULT_LOCALE, errandWords } from "./messages";
import { adapterFor } from "./sites/index";
import type { SiteAdapter, SiteHandoff, SiteSubmitResult } from "./sites/types";
import { checkSlot, invalidDetails, type SlotSnapshot } from "./slots";

/**
 * How long a booking waits in `awaiting_code` for the code, and the keep-alive of the browser session held for it.
 * Each `needs_code` restarts it, as the site's last action also restarts the session's keep-alive.
 *
 * Browser Run takes a `keep_alive` of at most 10 minutes, so the wait cannot be longer than that.
 */
export const CODE_WAIT_MS = 10 * 60_000;

/**
 * How long a booking's record (with the guest's name, phone, email and requests) is kept once the booking has
 * ended, after which the alarm deletes it. See {@link BookingRecord.endedAt}.
 */
export const RETENTION_MS = 7 * 24 * 60 * 60_000;

/**
 * How long a booking may stay `confirming` before the alarm takes the operation as lost (the object was evicted
 * or crashed mid-way). Well past the few 30-second steps a confirmation takes.
 */
export const CONFIRMING_WATCHDOG_MS = 10 * 60_000;

/** What a `BookingObject` stores for its booking. */
export interface BookingRecord {
	booking: Booking;
	/**
	 * The language `prepareBooking` was called in: the one a call that names none, and the alarm, write in. Absent
	 * on a booking stored before bookings kept their language; see {@link localeOf}.
	 */
	locale?: ErrandLocale;
	/** The slot seen when the booking was prepared. `null` until then. */
	slot: SlotSnapshot | null;
	/**
	 * The browser session kept open for the code, from `needs_code` until the booking leaves `awaiting_code` (and
	 * while it is `confirming` from there). `expiresAt` is in epoch milliseconds.
	 */
	session: { id: string; expiresAt: number } | null;
	/** The booking's page on the site, from the `booked` result, for cancelling it. `null` until booked. */
	reservationUrl: string | null;
	/**
	 * When the booking ended, in epoch milliseconds; the record is deleted {@link RETENTION_MS} after it. For
	 * `failed`, `cancelled` and `handed_off`, when it moved there; for `booked`, the visit (or when it was booked,
	 * if that is later); for a `prepared` booking left by `slot_changed`, which is not to be confirmed again, when
	 * the slot was found changed. `null` (or absent, on a record stored before this was kept) while the booking is
	 * open.
	 */
	endedAt?: number | null;
}

/** Where {@link BookingFlow} keeps its record and schedules its alarm. The Durable Object's storage, or a fake. */
export interface BookingStore {
	load(): Promise<BookingRecord | null>;
	save(record: BookingRecord): Promise<void>;
	/** Schedules {@link BookingFlow.alarm} at `at` (epoch milliseconds), replacing any earlier one. */
	setAlarm(at: number): Promise<void>;
	deleteAlarm(): Promise<void>;
	/** Deletes the record and the alarm, leaving the store as before {@link save} was first called. */
	clear(): Promise<void>;
}

/** What {@link BookingFlow} needs. */
export interface BookingFlowDeps {
	store: BookingStore;
	browsers: BrowserLauncher;
	adapters: readonly SiteAdapter[];
	/** The current time in epoch milliseconds. */
	now: () => number;
}

/**
 * The state machine of one booking, which `BookingObject` (the Durable Object for that booking) runs.
 *
 * `prepared → confirming → (awaiting_code →) booked`, ending instead in `failed`, `handed_off` or `cancelled`.
 * `confirming` comes back to `prepared` when the slot changed, and `awaiting_code` comes back from `confirming`
 * when the site asks for the code again.
 *
 * Only one operation that drives the site runs at a time: a second one that arrives meanwhile gets `unchanged`,
 * so that an approval pressed twice cannot book twice. Results that the site reports are never thrown; a method
 * throws only when storage does.
 *
 * {@link RETENTION_MS} after a booking ended (see {@link BookingRecord.endedAt}), the alarm deletes its record, and
 * the booking is then not found.
 */
export class BookingFlow {
	readonly #deps: BookingFlowDeps;
	#busy = false;

	constructor(deps: BookingFlowDeps) {
		this.#deps = deps;
	}

	/** The booking, or `null` if {@link prepare} has not made it. */
	async get(): Promise<Booking | null> {
		return (await this.#deps.store.load())?.booking ?? null;
	}

	/**
	 * Serves `prepareBooking`: makes booking `id`, checks on the site that the slot is open, fills in the form up to
	 * the button that books, and closes the browser, so that the approval may take any time.
	 *
	 * @param locale The language of the result's texts, kept with the booking for later texts.
	 * @returns `ok` with the `prepared` booking and the confirmation page; `slot_changed` with the booking left
	 *   `prepared` (until it is deleted) when the slot is not open; `handoff` (no booking when the site is not supported) or `failed`.
	 */
	async prepare(
		id: string,
		details: BookingDetails,
		locale: ErrandLocale = DEFAULT_LOCALE,
	): Promise<PrepareBookingResult> {
		const words = errandWords(locale);
		const existing = await this.#deps.store.load();
		if (existing !== null || this.#busy) {
			return failed(words.alreadyPrepared(id), existing?.booking ?? null);
		}
		const invalid = invalidDetails(details, locale);
		if (invalid !== null) {
			return failed(invalid, null);
		}
		const adapter = adapterFor(details.storeUrl, this.#deps.adapters);
		if (adapter === null) {
			return {
				kind: "handoff",
				reason: "unsupported_site",
				url: details.storeUrl,
				booking: null,
				screenshot: null,
			};
		}

		const record: BookingRecord = {
			booking: {
				id,
				status: "prepared",
				details,
				confirmationNumber: null,
				reason: null,
			},
			locale,
			slot: null,
			session: null,
			reservationUrl: null,
			endedAt: null,
		};
		this.#busy = true;
		let session: BrowserSession | null = null;
		try {
			try {
				session = await this.#deps.browsers.launch();
			} catch (error) {
				console.error(`errand: no browser to prepare ${id}`, error);
				return await this.#fail(
					record,
					words.launchFailed(describeError(error, locale)),
					null,
				);
			}
			const check = await checkSlot(
				adapter,
				session.page,
				details,
				null,
				locale,
			);
			if (check.kind === "handoff") {
				return await this.#handOff(record, adapter, check, locale);
			}
			if (check.kind === "changed") {
				const screenshot = await capture(session.page);
				record.endedAt = this.#deps.now();
				await this.#save(record);
				return {
					kind: "slot_changed",
					booking: record.booking,
					change: check.change,
					alternatives: check.alternatives,
					screenshot,
				};
			}
			const filled = await adapter.fill(session.page, details);
			if (filled.kind === "handoff") {
				return await this.#handOff(record, adapter, filled, locale);
			}
			record.slot = {
				startsAt: check.slot.startsAt,
				seatType: check.slot.seatType,
			};
			await this.#save(record);
			return {
				kind: "ok",
				booking: record.booking,
				screenshot: filled.screenshot,
			};
		} catch (error) {
			console.error(`errand: preparing ${id} failed`, error);
			return await this.#fail(
				record,
				words.fillFailed(describeError(error, locale)),
				await captureQuietly(session?.page),
			);
		} finally {
			this.#busy = false;
			await closeQuietly(session);
		}
	}

	/**
	 * Serves `confirmBooking`: in a new browser, checks again that the prepared slot is open and unchanged, fills in
	 * the form and presses the button that books. Call it only after the person approved.
	 *
	 * When the site asks for a code, the browser is kept for {@link CODE_WAIT_MS} for {@link submitCode}.
	 *
	 * @param locale The language of the result's texts; the booking's ({@link localeOf}) when omitted.
	 * @returns `ok` with the `booked` booking; `needs_code`; `slot_changed` without submitting, leaving the
	 *   booking `prepared` until it is deleted; `unchanged` unless the booking is `prepared` and no other operation
	 *   runs; `handoff` only from before the button that books; `failed`, also when the site may have booked but
	 *   its page does not say so.
	 */
	async confirm(locale?: ErrandLocale): Promise<CompleteBookingResult> {
		const record = await this.#deps.store.load();
		if (record === null) {
			return notFound(locale);
		}
		if (this.#busy || record.booking.status !== "prepared") {
			return unchanged(record);
		}
		const language = locale ?? localeOf(record);
		const words = errandWords(language);
		const adapter = this.#adapterOf(record);
		if (adapter === null) {
			return await this.#fail(record, lostAdapterReason(language), null);
		}

		this.#busy = true;
		const { id, details } = record.booking;
		let session: BrowserSession | null = null;
		let keep = false;
		let submitted = false;
		try {
			await this.#moveTo(record, "confirming");
			try {
				session = await this.#deps.browsers.launch({
					keepAliveMs: CODE_WAIT_MS,
				});
			} catch (error) {
				console.error(`errand: no browser to confirm ${id}`, error);
				return await this.#fail(
					record,
					words.launchFailed(describeError(error, language)),
					null,
				);
			}
			const { page } = session;
			const check = await checkSlot(
				adapter,
				page,
				details,
				record.slot,
				language,
			);
			if (check.kind === "handoff") {
				return await this.#handOff(record, adapter, check, language);
			}
			if (check.kind === "changed") {
				const screenshot = await capture(page);
				record.endedAt = this.#deps.now();
				await this.#moveTo(record, "prepared");
				return {
					kind: "slot_changed",
					booking: record.booking,
					change: check.change,
					alternatives: check.alternatives,
					screenshot,
				};
			}
			const filled = await adapter.fill(page, details);
			if (filled.kind === "handoff") {
				return await this.#handOff(record, adapter, filled, language);
			}
			submitted = true;
			const outcome = await adapter.submit(page);
			const result = await this.#settle(
				record,
				adapter,
				session,
				outcome,
				language,
			);
			keep = result.kind === "needs_code";
			return result;
		} catch (error) {
			console.error(`errand: confirming ${id} failed`, error);
			const detail = describeError(error, language);
			return await this.#fail(
				record,
				submitted ? words.unsure(detail) : words.operateFailed(detail),
				await captureQuietly(session?.page),
			);
		} finally {
			this.#busy = false;
			if (keep) {
				await session?.detach();
			} else {
				await closeQuietly(session);
			}
		}
	}

	/**
	 * Serves `submitCode`: reattaches to the browser kept at `needs_code`, enters `code` and reads what the site
	 * answers. Past {@link CODE_WAIT_MS} the booking fails as expired instead.
	 *
	 * @param locale The language of the result's texts; the booking's ({@link localeOf}) when omitted.
	 * @returns `ok` with the `booked` booking; `needs_code` again for a wrong code; `unchanged` unless the booking is
	 *   `awaiting_code` and no other operation runs; `failed`, also when the site may have booked but its page does
	 *   not say so.
	 */
	async submitCode(
		code: string,
		locale?: ErrandLocale,
	): Promise<CompleteBookingResult> {
		const record = await this.#deps.store.load();
		if (record === null) {
			return notFound(locale);
		}
		if (this.#busy || record.booking.status !== "awaiting_code") {
			return unchanged(record);
		}
		const language = locale ?? localeOf(record);
		const words = errandWords(language);
		const held = record.session;
		if (held === null || this.#deps.now() >= held.expiresAt) {
			return await this.#expire(record, language);
		}
		const adapter = this.#adapterOf(record);
		if (adapter === null) {
			await closeRemoteQuietly(this.#deps.browsers, held.id);
			return await this.#fail(record, lostAdapterReason(language), null);
		}

		this.#busy = true;
		const { id } = record.booking;
		let session: BrowserSession | null = null;
		let keep = false;
		try {
			await this.#moveTo(record, "confirming");
			try {
				session = await this.#deps.browsers.connect(held.id);
			} catch (error) {
				console.error(`errand: ${held.id} for ${id} has gone`, error);
				return await this.#fail(record, words.sessionGone, null);
			}
			const outcome = await adapter.enterCode(session.page, code.trim());
			const result = await this.#settle(
				record,
				adapter,
				session,
				outcome,
				language,
			);
			keep = result.kind === "needs_code";
			return result;
		} catch (error) {
			console.error(`errand: entering the code for ${id} failed`, error);
			return await this.#fail(
				record,
				words.unsure(describeError(error, language)),
				await captureQuietly(session?.page),
			);
		} finally {
			this.#busy = false;
			if (keep) {
				await session?.detach();
			} else {
				await closeQuietly(session);
			}
		}
	}

	/**
	 * Serves `cancelBooking`. A `prepared` booking is dropped and an `awaiting_code` one has its kept browser closed,
	 * neither touching the site; a `booked` one is cancelled on the site, staying `booked` if that fails.
	 *
	 * @param locale The language of the result's texts; the booking's ({@link localeOf}) when omitted.
	 * @returns `ok` with the `cancelled` booking; `unchanged` while another operation runs or once the booking has
	 *   ended; `handoff` when the site needs a person to cancel; `failed`.
	 */
	async cancel(locale?: ErrandLocale): Promise<CancelBookingResult> {
		const record = await this.#deps.store.load();
		if (record === null) {
			return notFound(locale);
		}
		if (this.#busy) {
			return unchanged(record);
		}
		switch (record.booking.status) {
			case "prepared":
				await this.#moveTo(record, "cancelled");
				return { kind: "ok", booking: record.booking, screenshot: null };
			case "awaiting_code":
				this.#busy = true;
				try {
					if (record.session !== null) {
						await closeRemoteQuietly(this.#deps.browsers, record.session.id);
					}
					record.session = null;
					await this.#moveTo(record, "cancelled");
				} finally {
					this.#busy = false;
				}
				return { kind: "ok", booking: record.booking, screenshot: null };
			case "booked":
				return await this.#cancelBooked(record, locale ?? localeOf(record));
			default:
				return unchanged(record);
		}
	}

	/**
	 * Runs when the alarm fires: fails a booking whose code did not come in time, closing its kept browser, and a
	 * booking left `confirming` by an operation that is no longer running, their `reason` in the booking's
	 * language; and deletes the record of a booking that ended {@link RETENTION_MS} ago.
	 */
	async alarm(): Promise<void> {
		const record = await this.#deps.store.load();
		if (record === null) {
			return;
		}
		const { status } = record.booking;
		const now = this.#deps.now();
		if (this.#busy) {
			// An operation that saves sets the alarm again, but a cancellation that fails on the site saves nothing.
			await this.#deps.store.setAlarm(now + CONFIRMING_WATCHDOG_MS);
			return;
		}
		if (status === "awaiting_code") {
			if (record.session === null || now >= record.session.expiresAt) {
				await this.#expire(record, localeOf(record));
			} else {
				await this.#deps.store.setAlarm(record.session.expiresAt);
			}
			return;
		}
		if (status === "confirming") {
			console.error(`errand: ${record.booking.id} was left confirming`);
			if (record.session !== null) {
				await closeRemoteQuietly(this.#deps.browsers, record.session.id);
			}
			await this.#fail(record, errandWords(localeOf(record)).interrupted, null);
			return;
		}
		const deleteAt = deleteAtOf(record);
		if (deleteAt === null) {
			return;
		}
		if (now >= deleteAt) {
			await this.#deps.store.clear();
		} else {
			await this.#deps.store.setAlarm(deleteAt);
		}
	}

	async #cancelBooked(
		record: BookingRecord,
		locale: ErrandLocale,
	): Promise<CancelBookingResult> {
		const words = errandWords(locale);
		const adapter = this.#adapterOf(record);
		if (adapter === null) {
			return failed(lostAdapterReason(locale), record.booking);
		}
		this.#busy = true;
		const { id } = record.booking;
		let session: BrowserSession | null = null;
		try {
			try {
				session = await this.#deps.browsers.launch();
			} catch (error) {
				console.error(`errand: no browser to cancel ${id}`, error);
				return failed(
					words.launchFailed(describeError(error, locale)),
					record.booking,
				);
			}
			const outcome = await adapter.cancel(
				session.page,
				record.booking,
				record.reservationUrl,
			);
			if (outcome.kind === "handoff") {
				// The booking stays on the site, so it stays `booked` rather than being handed off.
				return {
					kind: "handoff",
					reason: outcome.reason,
					url: adapter.bookingPageUrl(record.booking.details),
					booking: record.booking,
					screenshot: outcome.screenshot,
				};
			}
			await this.#moveTo(record, "cancelled");
			return {
				kind: "ok",
				booking: record.booking,
				screenshot: outcome.screenshot,
			};
		} catch (error) {
			console.error(`errand: cancelling ${id} failed`, error);
			return failed(
				words.cancelFailed(describeError(error, locale)),
				record.booking,
				await captureQuietly(session?.page),
			);
		} finally {
			this.#busy = false;
			await closeQuietly(session);
		}
	}

	/** Records what the site answered to the button that books or to the code. Leaves `session` to the caller. */
	async #settle(
		record: BookingRecord,
		adapter: SiteAdapter,
		session: BrowserSession,
		outcome: SiteSubmitResult,
		locale: ErrandLocale,
	): Promise<CompleteBookingResult> {
		switch (outcome.kind) {
			case "booked":
				record.booking = {
					...record.booking,
					confirmationNumber: outcome.confirmationNumber,
				};
				record.reservationUrl = outcome.reservationUrl;
				record.session = null;
				await this.#moveTo(record, "booked");
				return {
					kind: "ok",
					booking: record.booking,
					screenshot: outcome.screenshot,
				};
			case "needs_code":
				record.session = {
					id: session.id,
					expiresAt: this.#deps.now() + CODE_WAIT_MS,
				};
				await this.#moveTo(record, "awaiting_code");
				return {
					kind: "needs_code",
					booking: record.booking,
					channel: outcome.channel,
					destination: outcome.destination,
					screenshot: outcome.screenshot,
				};
			case "unsure":
				return await this.#fail(
					record,
					errandWords(locale).outcomeUnread,
					outcome.screenshot,
				);
			case "handoff":
				return await this.#handOff(record, adapter, outcome, locale);
		}
	}

	async #expire(
		record: BookingRecord,
		locale: ErrandLocale,
	): Promise<ErrandFailed> {
		if (record.session !== null) {
			await closeRemoteQuietly(this.#deps.browsers, record.session.id);
		}
		return await this.#fail(record, errandWords(locale).codeExpired, null);
	}

	async #handOff(
		record: BookingRecord,
		adapter: SiteAdapter,
		handoff: SiteHandoff,
		locale: ErrandLocale,
	): Promise<ErrandHandoff> {
		record.booking = {
			...record.booking,
			reason: errandWords(locale).handoffReason[handoff.reason],
		};
		record.session = null;
		await this.#moveTo(record, "handed_off");
		return {
			kind: "handoff",
			reason: handoff.reason,
			url: adapter.bookingPageUrl(record.booking.details),
			booking: record.booking,
			screenshot: handoff.screenshot,
		};
	}

	async #fail(
		record: BookingRecord,
		reason: string,
		screenshot: PngBytes | null,
	): Promise<ErrandFailed> {
		record.booking = { ...record.booking, reason };
		record.session = null;
		await this.#moveTo(record, "failed");
		return failed(reason, record.booking, screenshot);
	}

	/**
	 * Sets the status, keeping `reason` only for the statuses that carry one, and `endedAt` as
	 * {@link BookingRecord.endedAt} describes. A `prepared` booking keeps the `endedAt` its caller set.
	 */
	async #moveTo(record: BookingRecord, status: BookingStatus): Promise<void> {
		const keepsReason = status === "failed" || status === "handed_off";
		record.booking = {
			...record.booking,
			status,
			reason: keepsReason ? record.booking.reason : null,
		};
		const now = this.#deps.now();
		switch (status) {
			case "booked": {
				const visit = Date.parse(record.booking.details.startsAt);
				record.endedAt = Number.isNaN(visit) ? now : Math.max(now, visit);
				break;
			}
			case "failed":
			case "cancelled":
			case "handed_off":
				record.endedAt = now;
				break;
			case "prepared":
				break;
			default:
				record.endedAt = null;
		}
		await this.#save(record);
	}

	/** Stores `record` and points the alarm at whatever its status waits on, or at deleting it once ended. */
	async #save(record: BookingRecord): Promise<void> {
		await this.#deps.store.save(record);
		const { status } = record.booking;
		const deleteAt = deleteAtOf(record);
		if (status === "confirming") {
			await this.#deps.store.setAlarm(
				this.#deps.now() + CONFIRMING_WATCHDOG_MS,
			);
		} else if (status === "awaiting_code" && record.session !== null) {
			await this.#deps.store.setAlarm(record.session.expiresAt);
		} else if (deleteAt !== null) {
			await this.#deps.store.setAlarm(deleteAt);
		} else {
			await this.#deps.store.deleteAlarm();
		}
	}

	#adapterOf(record: BookingRecord): SiteAdapter | null {
		return adapterFor(record.booking.details.storeUrl, this.#deps.adapters);
	}
}

/**
 * The `reason` for a booking whose site lost its adapter after it was prepared, i.e. the adapter was removed in a
 * deploy while the booking was open.
 */
function lostAdapterReason(locale: ErrandLocale): string {
	return errandWords(locale).handoffReason.unsupported_site;
}

/** When the alarm deletes `record`: {@link RETENTION_MS} after it ended, or `null` while it is open. */
function deleteAtOf(record: BookingRecord): number | null {
	return record.endedAt === undefined || record.endedAt === null
		? null
		: record.endedAt + RETENTION_MS;
}

/** The language `record`'s booking was prepared in; {@link DEFAULT_LOCALE} for one stored without it. */
export function localeOf(record: BookingRecord): ErrandLocale {
	return record.locale ?? DEFAULT_LOCALE;
}

function failed(
	reason: string,
	booking: Booking | null,
	screenshot: PngBytes | null = null,
): ErrandFailed {
	return { kind: "failed", reason, booking, screenshot };
}

function notFound(locale: ErrandLocale | undefined): ErrandFailed {
	return failed(errandWords(locale ?? DEFAULT_LOCALE).notFound, null);
}

function unchanged(record: BookingRecord): ErrandUnchanged {
	return { kind: "unchanged", booking: record.booking };
}
