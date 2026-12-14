import { DurableObject } from "cloudflare:workers";
import type {
	Booking,
	BookingDetails,
	CancelBookingResult,
	CompleteBookingResult,
	ErrandLocale,
	PrepareBookingResult,
} from "@agent/errand-contract";
import { BookingFlow, type BookingRecord } from "./booking-flow";
import { playwrightBrowsers } from "./browser";
import { SITE_ADAPTERS } from "./sites/index";

const RECORD_KEY = "record";

/**
 * The Durable Object (SQLite-backed) for one booking, named by the booking ID. `ErrandService` calls it over RPC;
 * each method serves the `ErrandService` method of the same purpose through {@link BookingFlow}, which holds the
 * state transitions, and the alarm expires a code that did not come in time and deletes an ended booking's
 * storage once it has been kept for `RETENTION_MS`.
 */
export class BookingObject extends DurableObject<CloudflareBindings> {
	readonly #flow: BookingFlow;

	constructor(ctx: DurableObjectState, env: CloudflareBindings) {
		super(ctx, env);
		const { storage } = ctx;
		this.#flow = new BookingFlow({
			store: {
				load: async () =>
					(await storage.get<BookingRecord>(RECORD_KEY)) ?? null,
				save: (record) => storage.put(RECORD_KEY, record),
				setAlarm: (at) => storage.setAlarm(at),
				deleteAlarm: () => storage.deleteAlarm(),
				clear: async () => {
					// deleteAll() leaves the alarm in place.
					await storage.deleteAlarm();
					await storage.deleteAll();
				},
			},
			browsers: playwrightBrowsers(env.BROWSER),
			adapters: SITE_ADAPTERS,
			now: () => Date.now(),
		});
	}

	/** Makes this object's booking as `id`, in `locale`. See {@link BookingFlow.prepare}. */
	prepare(
		id: string,
		details: BookingDetails,
		locale: ErrandLocale,
	): Promise<PrepareBookingResult> {
		return this.#flow.prepare(id, details, locale);
	}

	/** See {@link BookingFlow.confirm}. */
	confirm(locale?: ErrandLocale): Promise<CompleteBookingResult> {
		return this.#flow.confirm(locale);
	}

	/** See {@link BookingFlow.submitCode}. */
	submitCode(
		code: string,
		locale?: ErrandLocale,
	): Promise<CompleteBookingResult> {
		return this.#flow.submitCode(code, locale);
	}

	/** See {@link BookingFlow.cancel}. */
	cancel(locale?: ErrandLocale): Promise<CancelBookingResult> {
		return this.#flow.cancel(locale);
	}

	/** The booking, or `null` if it was never prepared. */
	get(): Promise<Booking | null> {
		return this.#flow.get();
	}

	/**
	 * Expires a code that did not come in time, or a confirmation that stopped mid-way, and deletes the storage of
	 * a booking that ended long enough ago.
	 */
	async alarm(): Promise<void> {
		await this.#flow.alarm();
	}
}
