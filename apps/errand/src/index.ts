import { WorkerEntrypoint } from "cloudflare:workers";
import type {
	Booking,
	BookingDetails,
	CancelBookingResult,
	CompleteBookingResult,
	ErrandService as ErrandServiceContract,
	PrepareBookingResult,
	SearchSlotsResult,
	SlotQuery,
} from "@agent/errand-contract";
import { playwrightBrowsers } from "./browser";
import { DEFAULT_LOCALE, parseLocale } from "./messages";
import { SITE_ADAPTERS } from "./sites/index";
import { searchSlots } from "./slots";

export { BookingObject } from "./booking-object";

/**
 * The RPC the agent calls through its Service Binding (see `@agent/errand-contract` for each method). Searching
 * runs here; each booking lives in its own `BookingObject`, named by the booking ID this entrypoint issues.
 *
 * Each method takes the caller's language as `unknown`, since an agent of another deploy may send none or one this
 * errand does not know; such a call is written in the booking's language, or in Japanese without a booking.
 */
export class ErrandService
	extends WorkerEntrypoint<CloudflareBindings>
	implements ErrandServiceContract
{
	searchSlots(query: SlotQuery, locale?: unknown): Promise<SearchSlotsResult> {
		return searchSlots(
			query,
			{
				browsers: playwrightBrowsers(this.env.BROWSER),
				adapters: SITE_ADAPTERS,
			},
			parseLocale(locale) ?? DEFAULT_LOCALE,
		);
	}

	async prepareBooking(
		details: BookingDetails,
		locale?: unknown,
	): Promise<PrepareBookingResult> {
		const id = crypto.randomUUID();
		return await this.#booking(id).prepare(
			id,
			details,
			parseLocale(locale) ?? DEFAULT_LOCALE,
		);
	}

	async confirmBooking(
		bookingId: string,
		locale?: unknown,
	): Promise<CompleteBookingResult> {
		return await this.#booking(bookingId).confirm(optionalLocale(locale));
	}

	async submitCode(
		bookingId: string,
		code: string,
		locale?: unknown,
	): Promise<CompleteBookingResult> {
		return await this.#booking(bookingId).submitCode(
			code,
			optionalLocale(locale),
		);
	}

	async cancelBooking(
		bookingId: string,
		locale?: unknown,
	): Promise<CancelBookingResult> {
		return await this.#booking(bookingId).cancel(optionalLocale(locale));
	}

	async getBooking(bookingId: string): Promise<Booking | null> {
		return await this.#booking(bookingId).get();
	}

	#booking(bookingId: string) {
		const { BOOKINGS } = this.env;
		return BOOKINGS.get(BOOKINGS.idFromName(bookingId));
	}
}

function optionalLocale(value: unknown) {
	return parseLocale(value) ?? undefined;
}

export default ErrandService;
