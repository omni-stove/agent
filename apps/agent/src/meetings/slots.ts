import { isJapaneseDayOff } from "../calendar/holidays";
import type { BusyInterval } from "../google/calendar";
import {
	addDays,
	dayStart,
	formatClock,
	localTime,
	type TimeZone,
	timeOnDay,
} from "../i18n/time-zone";
import type { SlotParts } from "./messages";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** Candidates start on this step from {@link WORKDAY_START_HOUR}. */
export const SLOT_STEP_MS = 30 * MINUTE_MS;
/** The hours (in the requester's time zone) a candidate lies within: it starts at or after the first and ends by the second. */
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

/** Splits `slot` into its day and times in `zone` for `meetingWords(locale).slot`. */
export function slotParts(slot: MeetingSlot, zone: TimeZone): SlotParts {
	const start = localTime(slot.start, zone);
	return {
		month: start.getUTCMonth() + 1,
		day: start.getUTCDate(),
		weekday: start.getUTCDay(),
		start: formatClock(slot.start, zone),
		end: formatClock(slot.end, zone),
		zone,
	};
}

/**
 * Whether the day of `zone` containing `at` is a business day: a weekday that is not a Japanese day off
 * (`isJapaneseDayOff`, which also counts the year-end break).
 */
export function isBusinessDay(at: number, zone: TimeZone): boolean {
	const weekday = localTime(at, zone).getUTCDay();
	return (
		weekday !== 0 && weekday !== 6 && !isJapaneseDayOff(new Date(at), zone)
	);
}

/**
 * Returns the period that spans `days` business days, starting on the first business day on or after the day of `zone`
 * containing `firstDay`. It runs from the start of the first of those days to the end of the last.
 */
export function businessDaysFrom(
	firstDay: number,
	days: number,
	zone: TimeZone,
): MeetingRange {
	let day = dayStart(firstDay, zone);
	let from: number | null = null;
	let last = day;
	for (let found = 0; found < days; day = addDays(day, 1, zone)) {
		if (isBusinessDay(day, zone)) {
			from ??= day;
			last = day;
			found++;
		}
	}
	return { from: from ?? dayStart(firstDay, zone), to: addDays(last, 1, zone) };
}

/**
 * The period looked in when none is given: {@link DEFAULT_BUSINESS_DAYS} business days from the day after `now`.
 *
 * @feature calendar
 */
export function defaultMeetingRange(now: number, zone: TimeZone): MeetingRange {
	return businessDaysFrom(addDays(now, 1, zone), DEFAULT_BUSINESS_DAYS, zone);
}

/**
 * Lists the slots of `durationMs` in `range` that start on a {@link SLOT_STEP_MS} step from 10:00 and end by
 * 19:00 in `zone` on a business day ({@link isBusinessDay}), do not start before `now`, and overlap none of `busy`;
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
	zone: TimeZone;
	limit?: number;
}): MeetingSlot[] {
	const { range, durationMs, busy, now, zone } = options;
	const limit = options.limit ?? MAX_CANDIDATES;
	const slots: MeetingSlot[] = [];
	if (!(durationMs > 0) || limit <= 0) {
		return slots;
	}
	for (
		let day = dayStart(range.from, zone);
		day < range.to && slots.length < limit;
		day = addDays(day, 1, zone)
	) {
		if (!isBusinessDay(day, zone)) {
			continue;
		}
		const close = timeOnDay(day, WORKDAY_END_HOUR * HOUR_MS, zone);
		for (
			let start = timeOnDay(day, WORKDAY_START_HOUR * HOUR_MS, zone);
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
