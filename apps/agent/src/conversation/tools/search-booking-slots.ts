import type {
	ErrandService,
	SearchSlotsResult,
	Slot,
} from "@agent/errand-contract";
import { HANDOFF_REASON_TEXT } from "../../bookings/card";
import { BOOKING_EVENT_DURATION_MS } from "../../bookings/desk";
import type { BusyInterval } from "../../google/calendar";
import type { ChatUser, ConversationTool, UserRegistry } from "../../types";
import { ToolError } from "../errors";
import {
	bookingSite,
	requirePartySize,
	requireRegistered,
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
 * Builds the conversation tool `search_booking_slots`, with which a registered user has errand look up the free
 * slots of a venue on a booking site for a date, a time range and a party size. Nothing is booked.
 *
 * When the requester linked Google with a scope that reads free/busy, each slot is marked when their calendar is
 * busy during it; a calendar that cannot be read leaves the slots unmarked rather than failing the search.
 *
 * @param deps `errand` is the errand Worker's Service Binding; `calendar` is `googleCalendarFor(env)`.
 */
export function searchBookingSlotsTool(deps: {
	users: UserRegistry;
	errand: Pick<ErrandService, "searchSlots">;
	calendar: SlotCalendar;
}): ConversationTool<SearchBookingSlotsInput, SearchBookingSlotsOutput> {
	return {
		name: "search_booking_slots",
		description: [
			"Look up the free slots of a restaurant on its booking site for a date, a time range and a party size,",
			"when the user asks to book a table or asks what is free. It books nothing. Only TableCheck",
			"(tablecheck.com) pages can be searched; for a venue on another site, do not call it: ask for what",
			"prepare_booking needs and call that, which hands the booking over with a card linking the page.",
			"Slots marked `overlaps_calendar: true` clash with an event in",
			"the user's Google Calendar; say so when offering them. Ask for what is missing (the venue's page, the",
			"date, the party size) instead of guessing. If `status` is `handed_off`, post `reply` as it is.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				store_url: {
					type: "string",
					description:
						"The venue's page on the booking site, exactly as it appears in the posts.",
				},
				date: {
					type: "string",
					description: "The date of the visit, YYYY-MM-DD.",
				},
				time_from: {
					type: "string",
					description:
						"The earliest start wanted, HH:MM in 24 hours, the venue's local time.",
				},
				time_to: {
					type: "string",
					description:
						"The latest start wanted, HH:MM in 24 hours, the venue's local time. Not before `time_from`.",
				},
				party_size: {
					type: "integer",
					minimum: 1,
					description: "How many people.",
				},
			},
			required: ["store_url", "date", "time_from", "time_to", "party_size"],
			additionalProperties: false,
		},
		async run(input, context) {
			const storeUrl = requireStoreUrl(input.store_url);
			const date = requireDate(input.date);
			const from = requireTime(input.time_from, "時間帯の始まり");
			const to = requireTime(input.time_to, "時間帯の終わり");
			if (from > to) {
				throw new ToolError(
					`時間帯の始まり（${from}）が終わり（${to}）より後になっています`,
				);
			}
			const partySize = requirePartySize(input.party_size);
			const site = bookingSite(storeUrl);
			if (site === null) {
				throw new ToolError(
					`${storeUrl.hostname} の空きは調べられません。今調べられる予約サイトは TableCheck だけです`,
				);
			}
			await requireRegistered(deps.users, context.user);
			let result: SearchSlotsResult;
			try {
				result = await deps.errand.searchSlots({
					site,
					storeUrl: storeUrl.toString(),
					date,
					timeRange: { from, to },
					partySize,
				});
			} catch (error) {
				console.error(`searching the slots of ${storeUrl} failed`, error);
				throw new ToolError(
					"予約サイトを操作する仕組みにつながらず、空きを調べられませんでした。しばらくしてからやり直してください",
				);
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
						reply: `空きを調べられませんでした。${HANDOFF_REASON_TEXT[result.reason]}。予約ページで続きを操作してください: ${result.url}`,
						url: result.url,
					};
				case "failed":
					throw new ToolError(`空きを調べられませんでした: ${result.reason}`);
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

function requireDate(value: unknown): string {
	const text = typeof value === "string" ? value.trim() : "";
	const match = DATE.exec(text);
	if (match === null) {
		throw new ToolError(
			`日付は YYYY-MM-DD で指定してください: ${JSON.stringify(value)}`,
		);
	}
	const [, year, month, day] = match.map(Number);
	const parsed = new Date(Date.UTC(year, month - 1, day));
	if (
		parsed.getUTCFullYear() !== year ||
		parsed.getUTCMonth() !== month - 1 ||
		parsed.getUTCDate() !== day
	) {
		throw new ToolError(`${text} という日付はありません`);
	}
	return text;
}

function requireTime(value: unknown, label: string): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (!TIME.test(text)) {
		throw new ToolError(
			`${label}は 24 時間制の HH:MM で指定してください: ${JSON.stringify(value)}`,
		);
	}
	return text;
}
