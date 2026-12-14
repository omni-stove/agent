import type {
	Booking,
	BookingDetails,
	CodeChannel,
	ErrandSite,
	HandoffReason,
	PngBytes,
	Slot,
	SlotQuery,
} from "@agent/errand-contract";
import type { Page } from "@cloudflare/playwright";

/** The tab a site adapter drives. It is a Browser Run tab opened by `src/browser.ts`; tests pass a fake. */
export type SitePage = Page;

/**
 * The site needs a person to carry on: the adapter stopped without pressing anything that books or cancels.
 * The caller turns it into an `ErrandHandoff` whose `url` comes from {@link SiteAdapter.bookingPageUrl}.
 */
export interface SiteHandoff {
	kind: "handoff";
	reason: HandoffReason;
	/** The page the adapter stopped on, or `null` if it could not be captured. */
	screenshot: PngBytes | null;
}

/** What {@link SiteAdapter.searchSlots} found. */
export type SiteSearchResult = { kind: "slots"; slots: Slot[] } | SiteHandoff;

/** What {@link SiteAdapter.fill} left on screen. */
export type SiteFillResult =
	| {
			kind: "filled";
			/** The confirmation page, right before the button that books. Goes on the approval card. */
			screenshot: PngBytes;
	  }
	| SiteHandoff;

/** What the site answered after {@link SiteAdapter.submit} or {@link SiteAdapter.enterCode}. */
export type SiteSubmitResult =
	| {
			kind: "booked";
			/** The reservation number the site issued. */
			confirmationNumber: string;
			/**
			 * The booking's own page on the site, the one the site's confirmation mail links to, which
			 * {@link SiteAdapter.cancel} opens. `null` when the site shows no link to it.
			 */
			reservationUrl: string | null;
			/** The page that shows the booking as done. */
			screenshot: PngBytes;
	  }
	| {
			kind: "needs_code";
			channel: CodeChannel;
			/** Where the code went, as the site shows it (possibly masked). */
			destination: string;
			/** The page with the code field. */
			screenshot: PngBytes;
	  }
	| {
			/**
			 * The page after the press shows neither the booking done nor it refused, so the site may have booked.
			 * Never a handoff: a person carrying on from the booking page could book a second time.
			 */
			kind: "unsure";
			/** The page as it was left, or `null` if it could not be captured. */
			screenshot: PngBytes | null;
	  }
	| SiteHandoff;

/** What {@link SiteAdapter.cancel} did. */
export type SiteCancelResult =
	| {
			kind: "cancelled";
			/** The page that shows the booking as cancelled. */
			screenshot: PngBytes;
	  }
	| SiteHandoff;

/**
 * The fixed steps that operate one booking site with selectors. errand uses no LLM: everything it does on a site
 * is written here, one adapter per site, and listed in `./index.ts`.
 *
 * Each step navigates on its own from wherever `page` is, except {@link submit} and {@link enterCode}, which
 * continue on the page the previous step left. A step throws when the page does not behave as written (a
 * selector is missing, a load times out); the caller turns that into a `failed` result with a screenshot.
 */
export interface SiteAdapter {
	/** The site this adapter operates. */
	site: ErrandSite;

	/** Whether `url` (a store's page) belongs to this site. Gets a parsed URL; never throws. */
	matches(url: URL): boolean;

	/**
	 * Looks up the open slots of `query.storeUrl` whose start falls in `query.timeRange` (both ends included) on
	 * `query.date` for `query.partySize`. Books nothing.
	 */
	searchSlots(page: SitePage, query: SlotQuery): Promise<SiteSearchResult>;

	/**
	 * Opens the booking form for `details.startsAt` and `details.partySize`, enters the guest's details and stops
	 * on the confirmation page, right before the button that books.
	 */
	fill(page: SitePage, details: BookingDetails): Promise<SiteFillResult>;

	/**
	 * Presses the button that books, on the page {@link fill} left, and reads what the site answers. A handoff
	 * comes only from before the press; after it, a page it cannot read gives `unsure`.
	 */
	submit(page: SitePage): Promise<SiteSubmitResult>;

	/**
	 * Enters `code` on the code page {@link submit} (or a previous call) left and reads what the site answers. A
	 * wrong code gives `needs_code` again, and a page it cannot read `unsure`.
	 */
	enterCode(page: SitePage, code: string): Promise<SiteSubmitResult>;

	/**
	 * Cancels `booking`, a booking this site confirmed, with its `confirmationNumber` and guest details.
	 *
	 * @param reservationUrl The `reservationUrl` the booking's `booked` result carried.
	 */
	cancel(
		page: SitePage,
		booking: Booking,
		reservationUrl: string | null,
	): Promise<SiteCancelResult>;

	/**
	 * The URL of the site's booking page with as much of `details` filled in as the site takes in a URL, for a
	 * person to carry on from when errand hands off. Builds the URL only; opens nothing.
	 */
	bookingPageUrl(details: BookingDetails): string;
}
