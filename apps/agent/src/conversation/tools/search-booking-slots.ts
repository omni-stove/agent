import type {
	ErrandService,
	SearchSlotsResult,
	Slot,
} from "@agent/errand-contract";
import { BOOKING_EVENT_DURATION_MS } from "../../bookings/desk";
import { bookingWords } from "../../bookings/messages";
import type { BusyInterval } from "../../google/calendar";
import type { Locale } from "../../i18n/locale";
import type { ChatUser, ConversationTool } from "../../types";
import { ToolError } from "../errors";
import {
	bookingSite,
	requirePartySize,
	requireStoreUrl,
} from "./booking-input";

/** The input of `search_booking_slots`, as the model sends it. */
export interface SearchBookingSlotsInput {
	store_url: string;
	/** `YYYY-MM-DD`, the venue's local date. */
	date: string;
	/** `HH:MM`, the venue's local time. */
	time_from: string;
	time_to: string;
	party_size: number;
}

/** A free slot as `search_booking_slots` returns it to the model. */
export interface FoundSlot {
	starts_at: string;
	seat_type: string | null;
	booking_url: string;
	/**
	 * Whether the requester's calendar is busy within {@link BOOKING_EVENT_DURATION_MS} from the slot's start;
	 * `null` when it was not read (see {@link SearchBookingSlotsOutput}'s `calendar`).
	 */
	overlaps_calendar: boolean | null;
}

/**
 * What `search_booking_slots` returns to the model.
 *
 * - `found`: the free slots in order of start (possibly none). `calendar` says whether the requester's calendar
 *   was read: `checked`, `not_linked` (no Google link that reads free/busy), `failed`, or `null` when there was
 *   no slot to check.
 * - `handed_off`: the site cannot be searched by errand; `reply`, with the booking page's link, is to be posted
 *   as it is.
 */
export type SearchBookingSlotsOutput =
	| {
			status: "found";
			slots: FoundSlot[];
			calendar: "checked" | "not_linked" | "failed" | null;
	  }
	| {
			status: "handed_off";
			reply: string;
			url: string;
	  };

/** The requester's calendar, as `GoogleCalendar` (src/google/calendar.ts) reads it. */
export interface SlotCalendar {
	/**
	 * Returns `user`'s busy intervals overlapping `[from, to)` (Unix epoch milliseconds), or `null` when they
	 * have no Google link that reads free/busy.
	 */
	busyIntervals(
		user: ChatUser,
		range: { from: number; to: number },
	): Promise<BusyInterval[] | null>;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Builds the conversation tool `search_booking_slots`, with which a user has errand look up the free
 * slots of a venue on a booking site for a date, a time range and a party size. Nothing is booked.
 *
 * When the requester linked Google with a scope that reads free/busy, each slot is marked when their calendar is
 * busy during it; a calendar that cannot be read leaves the slots unmarked rather than failing the search.
 *
 * @param deps `errand` is the errand Worker's Service Binding; `calendar` is `googleCalendarFor(env)`.
 */
export function searchBookingSlotsTool(deps: {
	errand: Pick<ErrandService, "searchSlots">;
	calendar: SlotCalendar;
}): ConversationTool<SearchBookingSlotsInput, SearchBookingSlotsOutput> {
	return {
		name: "search_booking_slots",
		description: [
			"Look up the free slots of a restaurant on TableCheck. When",
			"offering a slot marked `overlaps_calendar: true`, say it clashes with an event in the user's calendar.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				store_url: {
					type: "string",
					description: "The venue's page on the booking site.",
				},
				date: {
					type: "string",
					description: "YYYY-MM-DD.",
				},
				time_from: {
					type: "string",
					description:
						"The earliest start wanted, HH:MM in 24 hours, the venue's local time.",
				},
				time_to: {
					type: "string",
					description:
						"The latest start wanted, HH:MM in 24 hours, the venue's local time.",
				},
				party_size: {
					type: "integer",
					minimum: 1,
				},
			},
			required: ["store_url", "date", "time_from", "time_to", "party_size"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale } = context;
			const words = bookingWords(locale);
			const storeUrl = requireStoreUrl(input.store_url, locale);
			const date = requireDate(input.date, locale);
			const from = requireTime(input.time_from, words.labels.timeFrom, locale);
			const to = requireTime(input.time_to, words.labels.timeTo, locale);
			if (from > to) {
				throw new ToolError(words.timeRangeReversed(from, to));
			}
			const partySize = requirePartySize(input.party_size, locale);
			const site = bookingSite(storeUrl);
			if (site === null) {
				throw new ToolError(words.unsupportedSite(storeUrl.hostname), {
					final: true,
				});
			}
			let result: SearchSlotsResult;
			try {
				result = await deps.errand.searchSlots(
					{
						site,
						storeUrl: storeUrl.toString(),
						date,
						timeRange: { from, to },
						partySize,
					},
					locale,
				);
			} catch (error) {
				console.error(`searching the slots of ${storeUrl} failed`, error);
				throw new ToolError(words.searchUnreachable, { final: true });
			}
			switch (result.kind) {
				case "ok":
					return {
						status: "found",
						...(await markBusy(deps.calendar, context.user, result.slots)),
					};
				case "handoff":
					return {
						status: "handed_off",
						reply: words.searchHandedOff(
							words.handoffReason[result.reason],
							result.url,
						),
						url: result.url,
					};
				case "failed":
					throw new ToolError(words.searchFailed(result.reason), {
						final: true,
					});
			}
		},
	};
}

async function markBusy(
	calendar: SlotCalendar,
	user: ChatUser,
	slots: Slot[],
): Promise<{
	slots: FoundSlot[];
	calendar: "checked" | "not_linked" | "failed" | null;
}> {
	const spans = slots.map((slot) => {
		const start = Date.parse(slot.startsAt);
		return Number.isFinite(start)
			? { start, end: start + BOOKING_EVENT_DURATION_MS }
			: null;
	});
	const known = spans.filter((span) => span !== null);
	const unmarked = (state: "not_linked" | "failed" | null) => ({
		slots: slots.map((slot) => found(slot, null)),
		calendar: state,
	});
	if (known.length === 0) {
		return unmarked(null);
	}
	let busy: BusyInterval[] | null;
	try {
		busy = await calendar.busyIntervals(user, {
			from: Math.min(...known.map((span) => span.start)),
			to: Math.max(...known.map((span) => span.end)),
		});
	} catch (error) {
		console.error("reading the calendar for booking slots failed", error);
		return unmarked("failed");
	}
	if (busy === null) {
		return unmarked("not_linked");
	}
	const intervals = busy;
	return {
		slots: slots.map((slot, index) => {
			const span = spans[index];
			return found(
				slot,
				span === null || span === undefined
					? null
					: intervals.some(
							(interval) =>
								interval.start < span.end && span.start < interval.end,
						),
			);
		}),
		calendar: "checked",
	};
}

function found(slot: Slot, overlaps: boolean | null): FoundSlot {
	return {
		starts_at: slot.startsAt,
		seat_type: slot.seatType,
		booking_url: slot.bookingUrl,
		overlaps_calendar: overlaps,
	};
}

function requireDate(value: unknown, locale: Locale): string {
	const words = bookingWords(locale);
	const text = typeof value === "string" ? value.trim() : "";
	const match = DATE.exec(text);
	if (match === null) {
		throw new ToolError(words.dateInvalid(JSON.stringify(value)));
	}
	const [, year, month, day] = match.map(Number);
	const parsed = new Date(Date.UTC(year, month - 1, day));
	if (
		parsed.getUTCFullYear() !== year ||
		parsed.getUTCMonth() !== month - 1 ||
		parsed.getUTCDate() !== day
	) {
		throw new ToolError(words.noSuchDate(text));
	}
	return text;
}

function requireTime(value: unknown, label: string, locale: Locale): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (!TIME.test(text)) {
		throw new ToolError(
			bookingWords(locale).timeInvalid(label, JSON.stringify(value)),
		);
	}
	return text;
}
