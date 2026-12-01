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
import { SITE_ADAPTERS } from "./sites/index";
import { searchSlots } from "./slots";

export { BookingObject } from "./booking-object";

/**
 * The RPC the agent calls through its Service Binding (see `@agent/errand-contract` for each method). Searching
 * runs here; each booking lives in its own `BookingObject`, named by the booking ID this entrypoint issues.
 */
export class ErrandService
	extends WorkerEntrypoint<CloudflareBindings>
	implements ErrandServiceContract
{
	searchSlots(query: SlotQuery): Promise<SearchSlotsResult> {
		return searchSlots(query, {
			browsers: playwrightBrowsers(this.env.BROWSER),
			adapters: SITE_ADAPTERS,
		});
	}

	async prepareBooking(
		details: BookingDetails,
	): Promise<PrepareBookingResult> {
		const id = crypto.randomUUID();
		return await this.#booking(id).prepare(id, details);
	}

	async confirmBooking(
		bookingId: string,
	): Promise<CompleteBookingResult> {
		return await this.#booking(bookingId).confirm();
	}

	async submitCode(
		bookingId: string,
		code: string,
	): Promise<CompleteBookingResult> {
		return await this.#booking(bookingId).submitCode(code);
	}

	async cancelBooking(bookingId: string): Promise<CancelBookingResult> {
		return await this.#booking(bookingId).cancel();
	}

	async getBooking(bookingId: string): Promise<Booking | null> {
		return await this.#booking(bookingId).get();
	}

	#booking(bookingId: string) {
		const { BOOKINGS } = this.env;
		return BOOKINGS.get(BOOKINGS.idFromName(bookingId));
	}
}

export default ErrandService;
