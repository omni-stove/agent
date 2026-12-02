import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { remindersWords } from "./messages";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// JST has no daylight saving time, so a fixed offset is exact and no time zone database is needed.
const JST_OFFSET_MS = 9 * HOUR_MS;
const OPEN_HOUR = 9;
const CLOSE_HOUR = 18;

/** How long after a card is posted each reminder is due, before moving it into business hours. */
export const REMINDER_DELAYS_MS: readonly number[] = [DAY_MS, 3 * DAY_MS];

/** How many reminders a card gets at most. */
export const MAX_REMINDERS = REMINDER_DELAYS_MS.length;

/**
 * Moves a time into JST business hours: weekdays from 9:00 up to (not including) 18:00. Holidays are not
 * considered.
 *
 * @param at Unix epoch milliseconds.
 * @returns `at` itself if it is within business hours; otherwise 9:00 JST of the same day when `at` is a
 *   weekday before 9:00, else 9:00 JST of the next weekday.
 */
export function withinBusinessHours(at: number): number {
	const local = at + JST_OFFSET_MS;
	const dayStart = local - mod(local, DAY_MS);
	const hour = (local - dayStart) / HOUR_MS;
	if (isWeekday(dayStart)) {
		if (hour >= OPEN_HOUR && hour < CLOSE_HOUR) {
			return at;
		}
		if (hour < OPEN_HOUR) {
			return dayStart + OPEN_HOUR * HOUR_MS - JST_OFFSET_MS;
		}
	}
	return nextWeekdayOpening(at);
}

/** A business day's hours, in Unix epoch milliseconds: 9:00 JST up to (not including) 18:00 JST. */
export interface BusinessDay {
	opens: number;
	closes: number;
}

/**
 * Returns the business day of the JST day that contains `at`, or of the first weekday after it when that day is
 * a Saturday or Sunday. Holidays are not considered. Walk business days with `businessDay(day.opens + DAY)`.
 *
 * @param at Unix epoch milliseconds; the time of day does not matter.
 */
export function businessDay(at: number): BusinessDay {
	const local = at + JST_OFFSET_MS;
	const midnight = local - mod(local, DAY_MS) - JST_OFFSET_MS;
	const opens = withinBusinessHours(midnight);
	return { opens, closes: opens + (CLOSE_HOUR - OPEN_HOUR) * HOUR_MS };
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
 * @param text `YYYY-MM-DD`, taken as the opening of that day (9:00 JST), or `YYYY-MM-DDTHH:MM[:SS]` with an
 *   optional `Z` or `±HH:MM` offset, taken as JST without one.
 * @returns Unix epoch milliseconds, or `null` if `text` is in neither form or names a date that does not exist.
 */
export function parseJstTime(text: string): number | null {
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
	const zone = time?.[7];
	if (zone === undefined) {
		return local - JST_OFFSET_MS;
	}
	if (zone === "Z") {
		return local;
	}
	const sign = zone.startsWith("-") ? -1 : 1;
	const hours = Number(zone.slice(1, 3));
	const minutes = Number(zone.slice(4, 6));
	return local - sign * (hours * HOUR_MS + minutes * MINUTE_MS);
}

/**
 * Writes `at` (Unix epoch milliseconds) as JST in `locale`, e.g. 「2026年12月8日(火) 9:00」 or
 * "Tue, Dec 8, 2026, 9:00 JST".
 *
 * @param locale The thread's language. Left out for what the conversation model reads, which is in Japanese.
 */
export function jstLabel(at: number, locale: Locale = DEFAULT_LOCALE): string {
	const local = new Date(at + JST_OFFSET_MS);
	const minutes = String(local.getUTCMinutes()).padStart(2, "0");
	return remindersWords(locale).time(
		jstDateLabel(at, locale),
		local.getUTCHours(),
		minutes,
	);
}

/**
 * Writes the JST day of `at` (Unix epoch milliseconds) for the thread in its `locale`, e.g. 「2026年12月8日(火)」
 * or "Tue, Dec 8, 2026".
 */
export function jstDateLabel(at: number, locale: Locale): string {
	const local = new Date(at + JST_OFFSET_MS);
	return remindersWords(locale).date({
		year: local.getUTCFullYear(),
		month: local.getUTCMonth() + 1,
		day: local.getUTCDate(),
		weekday: local.getUTCDay(),
	});
}

/** Returns 9:00 JST of the first weekday after the JST day that contains `at`. */
function nextWeekdayOpening(at: number): number {
	const local = at + JST_OFFSET_MS;
	let dayStart = local - mod(local, DAY_MS) + DAY_MS;
	while (!isWeekday(dayStart)) {
		dayStart += DAY_MS;
	}
	return dayStart + OPEN_HOUR * HOUR_MS - JST_OFFSET_MS;
}

/** `localDayStart` is midnight of a JST day, shifted so that its UTC fields read as JST. */
function isWeekday(localDayStart: number): boolean {
	const day = new Date(localDayStart).getUTCDay();
	return day !== 0 && day !== 6;
}

function mod(value: number, divisor: number): number {
	return ((value % divisor) + divisor) % divisor;
}
