import { isJapaneseDayOff } from "../calendar/holidays";
import type { BusyInterval } from "../google/calendar";
import type { SlotParts } from "./messages";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const JST_OFFSET_MS = 9 * HOUR_MS;

/** Candidates start on this step from {@link WORKDAY_START_HOUR}. */
export const SLOT_STEP_MS = 30 * MINUTE_MS;
/** The hours (JST) a candidate lies within: it starts at or after the first and ends by the second. */
export const WORKDAY_START_HOUR = 10;
export const WORKDAY_END_HOUR = 19;
/** At most this many candidates are offered. */
export const MAX_CANDIDATES = 5;
/** The business days the default period spans. */
export const DEFAULT_BUSINESS_DAYS = 5;

/** A span of time in Unix epoch milliseconds, `start` < `end`. */
export interface MeetingSlot {
	start: number;
	end: number;
}

/** A period to look for candidates in, in Unix epoch milliseconds: `[from, to)`. */
export interface MeetingRange {
	from: number;
	to: number;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Returns the instant at which the JST day containing `at` starts. */
export function jstDayStart(at: number): number {
	return Math.floor((at + JST_OFFSET_MS) / DAY_MS) * DAY_MS - JST_OFFSET_MS;
}

/**
 * Reads `YYYY-MM-DD` as a JST day.
 *
 * @returns The instant the day starts, or `null` when `text` is not such a date or names no real day.
 */
export function parseJstDate(text: string): number | null {
	const match = DATE.exec(text.trim());
	if (match === null) {
		return null;
	}
	const [year, month, day] = match.slice(1).map(Number);
	const utc = new Date(Date.UTC(year, month - 1, day));
	if (
		utc.getUTCFullYear() !== year ||
		utc.getUTCMonth() !== month - 1 ||
		utc.getUTCDate() !== day
	) {
		return null;
	}
	return utc.getTime() - JST_OFFSET_MS;
}

/** Formats the JST day containing `at` as `YYYY-MM-DD`. */
export function formatJstDate(at: number): string {
	return new Date(at + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Formats `at` as ISO 8601 with JST's offset, e.g. `2026-12-10T10:00:00+09:00`, as `calendar`'s `find_slots` gives
 * candidates to the model.
 */
export function formatJstDateTime(at: number): string {
	return `${new Date(at + JST_OFFSET_MS).toISOString().slice(0, 19)}+09:00`;
}

/** Splits `slot` into its JST day and times for `meetingWords(locale).slot`. */
export function slotParts(slot: MeetingSlot): SlotParts {
	const start = new Date(slot.start + JST_OFFSET_MS);
	const end = new Date(slot.end + JST_OFFSET_MS);
	const time = (at: Date) => at.toISOString().slice(11, 16);
	return {
		month: start.getUTCMonth() + 1,
		day: start.getUTCDate(),
		weekday: start.getUTCDay(),
		start: time(start),
		end: time(end),
	};
}

/**
 * Whether the JST day starting at `dayStart` (see {@link jstDayStart}) is a business day: a weekday that is not a
 * Japanese day off (`isJapaneseDayOff`, which also counts the year-end break).
 */
export function isBusinessDay(dayStart: number): boolean {
	const weekday = new Date(dayStart + JST_OFFSET_MS).getUTCDay();
	return (
		weekday !== 0 && weekday !== 6 && !isJapaneseDayOff(new Date(dayStart))
	);
}

/**
 * Returns the period that spans `days` business days, starting on the first business day on or after the JST day
 * starting at `firstDay`. It runs from the start of the first of those days to the end of the last.
 */
export function businessDaysFrom(firstDay: number, days: number): MeetingRange {
	let day = jstDayStart(firstDay);
	let from: number | null = null;
	let last = day;
	for (let found = 0; found < days; day += DAY_MS) {
		if (isBusinessDay(day)) {
			from ??= day;
			last = day;
			found++;
		}
	}
	return { from: from ?? jstDayStart(firstDay), to: last + DAY_MS };
}

/**
 * The period looked in when none is given: {@link DEFAULT_BUSINESS_DAYS} business days from the day after `now`.
 *
 * @feature calendar
 */
export function defaultMeetingRange(now: number): MeetingRange {
	return businessDaysFrom(jstDayStart(now) + DAY_MS, DEFAULT_BUSINESS_DAYS);
}

/**
 * Lists the slots of `durationMs` in `range` that start on a {@link SLOT_STEP_MS} step from 10:00 JST and end by
 * 19:00 JST on a business day ({@link isBusinessDay}), do not start before `now`, and overlap none of `busy`;
 * earliest first, at most `limit`.
 *
 * @param busy Everyone's busy intervals together, in any order.
 * @feature calendar
 */
export function freeSlots(options: {
	range: MeetingRange;
	durationMs: number;
	busy: readonly BusyInterval[];
	now: number;
	limit?: number;
}): MeetingSlot[] {
	const { range, durationMs, busy, now } = options;
	const limit = options.limit ?? MAX_CANDIDATES;
	const slots: MeetingSlot[] = [];
	if (!(durationMs > 0) || limit <= 0) {
		return slots;
	}
	for (
		let day = jstDayStart(range.from);
		day < range.to && slots.length < limit;
		day += DAY_MS
	) {
		if (!isBusinessDay(day)) {
			continue;
		}
		const close = day + WORKDAY_END_HOUR * HOUR_MS;
		for (
			let start = day + WORKDAY_START_HOUR * HOUR_MS;
			start + durationMs <= close && slots.length < limit;
			start += SLOT_STEP_MS
		) {
			const end = start + durationMs;
			if (start < range.from || end > range.to || start < now) {
				continue;
			}
			if (!overlapsAny({ start, end }, busy)) {
				slots.push({ start, end });
			}
		}
	}
	return slots;
}

/** Whether `slot` overlaps any of `busy`; intervals that only touch it do not. */
export function overlapsAny(
	slot: MeetingSlot,
	busy: readonly BusyInterval[],
): boolean {
	return busy.some(
		(interval) => interval.start < slot.end && slot.start < interval.end,
	);
}
