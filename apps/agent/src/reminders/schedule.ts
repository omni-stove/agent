import type { Locale } from "../i18n/locale";
import {
	addDays,
	DEFAULT_TIME_ZONE,
	instantOf,
	localTime,
	type TimeZone,
	timeOnDay,
} from "../i18n/time-zone";
import { remindersWords } from "./messages";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const OPEN_HOUR = 9;
const CLOSE_HOUR = 18;

/** How long after a card is posted each reminder is due, before moving it into business hours. */
export const REMINDER_DELAYS_MS: readonly number[] = [DAY_MS, 3 * DAY_MS];

/** How many reminders a card gets at most. */
export const MAX_REMINDERS = REMINDER_DELAYS_MS.length;

/**
 * Moves a time into the business hours of `zone`: weekdays from 9:00 up to (not including) 18:00. Holidays are not
 * considered.
 *
 * @param at Unix epoch milliseconds.
 * @param zone Defaults to JST, the hours of what belongs to a whole thread, such as its question cards.
 * @returns `at` itself if it is within business hours; otherwise 9:00 of the same day when `at` is a
 *   weekday before 9:00, else 9:00 of the next weekday.
 * @feature request
 */
export function withinBusinessHours(
	at: number,
	zone: TimeZone = DEFAULT_TIME_ZONE,
): number {
	const hour = localTime(at, zone).getUTCHours();
	if (isWeekday(at, zone)) {
		if (hour >= OPEN_HOUR && hour < CLOSE_HOUR) {
			return at;
		}
		if (hour < OPEN_HOUR) {
			return timeOnDay(at, OPEN_HOUR * HOUR_MS, zone);
		}
	}
	return nextWeekdayOpening(at, zone);
}

/** A business day's hours, in Unix epoch milliseconds: 9:00 up to (not including) 18:00. */
export interface BusinessDay {
	opens: number;
	closes: number;
}

/**
 * Returns the business day of the day of `zone` that contains `at`, or of the first weekday after it when that day is
 * a Saturday or Sunday. Holidays are not considered. Walk business days with `businessDay(day.opens + DAY, zone)`.
 *
 * @param at Unix epoch milliseconds; the time of day does not matter.
 * @param zone Defaults to JST.
 */
export function businessDay(
	at: number,
	zone: TimeZone = DEFAULT_TIME_ZONE,
): BusinessDay {
	const opens = withinBusinessHours(timeOnDay(at, 0, zone), zone);
	return { opens, closes: timeOnDay(opens, CLOSE_HOUR * HOUR_MS, zone) };
}

/**
 * Returns when to send a card's reminders: {@link REMINDER_DELAYS_MS} after it was posted, each moved by
 * {@link withinBusinessHours}.
 *
 * Two delays can land on the same opening (posted Thursday 18:30 JST: Friday 18:30 and Sunday 18:30 both
 * become Monday 9:00), and two reminders at once would only repeat each other; the later one then moves to
 * the opening of the following weekday.
 *
 * @param postedAt When the card was posted, in Unix epoch milliseconds.
 * @returns The send times in order, strictly increasing, as Dates for the Agent's `this.schedule(Date, …)`.
 * @feature request
 */
export function reminderTimes(postedAt: number): Date[] {
	const times: number[] = [];
	for (const delay of REMINDER_DELAYS_MS) {
		let at = withinBusinessHours(postedAt + delay);
		const previous = times.at(-1);
		if (previous !== undefined && at <= previous) {
			at = nextWeekdayOpening(previous);
		}
		times.push(at);
	}
	return times.map((at) => new Date(at));
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
	/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * Reads a time a user gave, as the conversation model wrote it down.
 *
 * @param text `YYYY-MM-DD`, taken as the opening of that day (9:00 in `zone`), or `YYYY-MM-DDTHH:MM[:SS]` with an
 *   optional `Z` or `±HH:MM` offset, taken in `zone` without one.
 * @returns Unix epoch milliseconds, or `null` if `text` is in neither form or names a date that does not exist.
 */
export function parseTime(text: string, zone: TimeZone): number | null {
	const trimmed = text.trim();
	const date = DATE_ONLY.exec(trimmed);
	const time = date === null ? DATE_TIME.exec(trimmed) : null;
	const fields = date ?? time;
	if (fields === null) {
		return null;
	}
	const year = Number(fields[1]);
	const month = Number(fields[2]);
	const day = Number(fields[3]);
	const hour = time === null ? OPEN_HOUR : Number(time[4]);
	const minute = time === null ? 0 : Number(time[5]);
	const second = time?.[6] === undefined ? 0 : Number(time[6]);
	if (hour > 23 || minute > 59 || second > 59) {
		return null;
	}
	const local = Date.UTC(year, month - 1, day, hour, minute, second);
	const check = new Date(local);
	if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
		return null;
	}
	const offset = time?.[7];
	if (offset === undefined) {
		return instantOf(local, zone);
	}
	if (offset === "Z") {
		return local;
	}
	const sign = offset.startsWith("-") ? -1 : 1;
	const hours = Number(offset.slice(1, 3));
	const minutes = Number(offset.slice(4, 6));
	return local - sign * (hours * HOUR_MS + minutes * MINUTE_MS);
}

/**
 * Writes `at` (Unix epoch milliseconds) in `zone` and `locale`, e.g. 「2026年12月8日(火) 9:00」 or
 * "Tue, Dec 8, 2026, 9:00 JST".
 *
 * @param locale The thread's language.
 */
export function timeLabel(at: number, locale: Locale, zone: TimeZone): string {
	const local = localTime(at, zone);
	const minutes = String(local.getUTCMinutes()).padStart(2, "0");
	return remindersWords(locale).time(
		dateLabel(at, locale, zone),
		local.getUTCHours(),
		minutes,
		zone,
	);
}

/**
 * Writes the day of `zone` at `at` (Unix epoch milliseconds) for the thread in its `locale`, e.g. 「2026年12月8日(火)」
 * or "Tue, Dec 8, 2026".
 */
export function dateLabel(at: number, locale: Locale, zone: TimeZone): string {
	const local = localTime(at, zone);
	return remindersWords(locale).date({
		year: local.getUTCFullYear(),
		month: local.getUTCMonth() + 1,
		day: local.getUTCDate(),
		weekday: local.getUTCDay(),
	});
}

/** Returns 9:00 of the first weekday after the day of `zone` that contains `at`. */
function nextWeekdayOpening(
	at: number,
	zone: TimeZone = DEFAULT_TIME_ZONE,
): number {
	let day = addDays(at, 1, zone);
	while (!isWeekday(day, zone)) {
		day = addDays(day, 1, zone);
	}
	return timeOnDay(day, OPEN_HOUR * HOUR_MS, zone);
}

function isWeekday(at: number, zone: TimeZone): boolean {
	const day = localTime(at, zone).getUTCDay();
	return day !== 0 && day !== 6;
}
