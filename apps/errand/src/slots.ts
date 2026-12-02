import type {
	BookingDetails,
	ErrandLocale,
	SearchSlotsResult,
	Slot,
	SlotQuery,
} from "@agent/errand-contract";
import type { BrowserLauncher, BrowserSession } from "./browser";
import { captureQuietly, closeQuietly, describeError } from "./capture";
import { localParts } from "./local-parts";
import { DEFAULT_LOCALE, errandWords, LocalizedError } from "./messages";
import { adapterFor } from "./sites/index";
import type { SiteAdapter, SiteHandoff, SitePage } from "./sites/types";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export { localParts };

/**
 * Checks `details` before any site is opened.
 *
 * @returns Why `details` cannot be booked, in `locale`, for a `failed` result, or `null` when it can.
 */
export function invalidDetails(
	details: BookingDetails,
	locale: ErrandLocale,
): string | null {
	const words = errandWords(locale);
	if (localParts(details.startsAt) === null) {
		return words.startsAtMalformed(details.startsAt);
	}
	if (!Number.isInteger(details.partySize) || details.partySize < 1) {
		return words.partySizeMalformed(details.partySize);
	}
	for (const field of ["name", "phone", "email"] as const) {
		if (details[field].trim() === "") {
			return words.guestFieldEmpty(field);
		}
	}
	return null;
}

/**
 * Checks `query` before any site is opened.
 *
 * @returns Why `query` cannot be searched, in `locale`, for a `failed` result, or `null` when it can.
 */
export function invalidQuery(
	query: SlotQuery,
	locale: ErrandLocale,
): string | null {
	const words = errandWords(locale);
	if (!DATE.test(query.date) || Number.isNaN(Date.parse(query.date))) {
		return words.dateMalformed(query.date);
	}
	const { from, to } = query.timeRange;
	if (!TIME.test(from) || !TIME.test(to)) {
		return words.timeRangeMalformed(from, to);
	}
	if (from > to) {
		return words.timeRangeReversed(from, to);
	}
	if (!Number.isInteger(query.partySize) || query.partySize < 1) {
		return words.partySizeMalformed(query.partySize);
	}
	return null;
}

/**
 * Keeps the slots of `slots` that start on `query.date` within `query.timeRange` (both ends included), ordered
 * by start. An adapter is expected to return only those already; this holds the contract if one strays.
 */
export function slotsWithin(slots: Slot[], query: SlotQuery): Slot[] {
	return slots
		.filter((slot) => {
			const parts = localParts(slot.startsAt);
			return (
				parts !== null &&
				parts.date === query.date &&
				parts.time >= query.timeRange.from &&
				parts.time <= query.timeRange.to
			);
		})
		.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

/** The slot a booking was prepared for, kept to tell at confirmation whether it has changed. */
export interface SlotSnapshot {
	startsAt: string;
	seatType: string | null;
}

/** What {@link checkSlot} found. */
export type SlotCheck =
	| { kind: "available"; slot: Slot }
	| { kind: "changed"; change: string; alternatives: Slot[] }
	| SiteHandoff;

/**
 * Looks up on the site whether the slot `details` asks for is still open, and still the one in `expected`.
 *
 * When it is not, it looks up the day's other open slots for the same party size as `alternatives`. A slot
 * counts as the same when it starts at the same instant and, if `expected` is given, has the same seat type.
 *
 * @param expected The slot seen when the booking was prepared; `null` when preparing it.
 * @param locale The language of `change`.
 * @throws What the adapter throws.
 */
export async function checkSlot(
	adapter: SiteAdapter,
	page: SitePage,
	details: BookingDetails,
	expected: SlotSnapshot | null,
	locale: ErrandLocale,
): Promise<SlotCheck> {
	const parts = localParts(details.startsAt);
	if (parts === null) {
		throw new LocalizedError((language) =>
			errandWords(language).startsAtUnreadable(details.startsAt),
		);
	}
	const query: SlotQuery = {
		site: adapter.site,
		storeUrl: details.storeUrl,
		date: parts.date,
		timeRange: { from: parts.time, to: parts.time },
		partySize: details.partySize,
	};
	const found = await adapter.searchSlots(page, query);
	if (found.kind === "handoff") {
		return found;
	}
	const wanted = Date.parse(details.startsAt);
	const sameTime = slotsWithin(found.slots, query).filter(
		(candidate) => Date.parse(candidate.startsAt) === wanted,
	);
	const exact = sameTime.find(
		(candidate) =>
			expected === null || candidate.seatType === expected.seatType,
	);
	if (exact !== undefined) {
		return { kind: "available", slot: exact };
	}
	const slot = sameTime[0];

	const dayQuery: SlotQuery = {
		...query,
		timeRange: { from: "00:00", to: "23:59" },
	};
	const day = await adapter.searchSlots(page, dayQuery);
	const alternatives =
		day.kind === "slots" ? slotsWithin(day.slots, dayQuery) : [];
	const words = errandWords(locale);
	const times = alternatives.map(
		(other) => localParts(other.startsAt)?.time ?? other.startsAt,
	);
	const others =
		times.length === 0 ? words.noOtherSlots : words.otherSlots(times);
	const { date, time } = parts;
	const was = expected?.seatType ?? words.noSeatType;
	const now = slot?.seatType ?? words.noSeatType;
	const change =
		slot === undefined
			? words.slotNotOpen(date, time, details.partySize, others)
			: words.seatChanged(time, was, now, others);
	return { kind: "changed", change, alternatives };
}

/** What {@link searchSlots} needs. */
export interface SearchDeps {
	browsers: BrowserLauncher;
	adapters: readonly SiteAdapter[];
}

/**
 * Serves `ErrandService.searchSlots`: opens a browser, looks up the open slots for `query` on the store's site and
 * closes the browser. Nothing is stored.
 *
 * @returns The open slots by start; `handoff` (`unsupported_site`) when no adapter matches `query.storeUrl`;
 *   `failed`, with its `reason` in `locale`, when `query` is malformed, no browser starts or the site does not
 *   behave as the adapter expects.
 */
export async function searchSlots(
	query: SlotQuery,
	deps: SearchDeps,
	locale: ErrandLocale = DEFAULT_LOCALE,
): Promise<SearchSlotsResult> {
	const words = errandWords(locale);
	const invalid = invalidQuery(query, locale);
	if (invalid !== null) {
		return {
			kind: "failed",
			reason: invalid,
			booking: null,
			screenshot: null,
		};
	}
	const adapter = adapterFor(query.storeUrl, deps.adapters);
	if (adapter === null) {
		return {
			kind: "handoff",
			reason: "unsupported_site",
			url: query.storeUrl,
			booking: null,
			screenshot: null,
		};
	}

	let session: BrowserSession;
	try {
		session = await deps.browsers.launch();
	} catch (error) {
		console.error("errand: no browser to search slots", error);
		return {
			kind: "failed",
			reason: words.launchFailed(describeError(error, locale)),
			booking: null,
			screenshot: null,
		};
	}
	try {
		const siteQuery = { ...query, site: adapter.site };
		const found = await adapter.searchSlots(session.page, siteQuery);
		if (found.kind === "handoff") {
			return {
				kind: "handoff",
				reason: found.reason,
				url: query.storeUrl,
				booking: null,
				screenshot: found.screenshot,
			};
		}
		return { kind: "ok", slots: slotsWithin(found.slots, siteQuery) };
	} catch (error) {
		console.error(`errand: searching ${query.storeUrl} failed`, error);
		return {
			kind: "failed",
			reason: words.searchFailed(describeError(error, locale)),
			booking: null,
			screenshot: await captureQuietly(session.page),
		};
	} finally {
		await closeQuietly(session);
	}
}
