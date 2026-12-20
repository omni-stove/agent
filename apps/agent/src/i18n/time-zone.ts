import type { Locale } from "./locale";

/** An IANA time zone name as the runtime writes it, e.g. `America/New_York`; made by {@link parseTimeZone}. */
export type TimeZone = string;

/** The zone of a user who chose none, and of what belongs to no one user (the channels' digests, business hours). */
export const DEFAULT_TIME_ZONE: TimeZone = "Asia/Tokyo";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const formatters = new Map<TimeZone, Intl.DateTimeFormat>();

/**
 * Reads an IANA time zone name, in any case and with spaces for its underscores (`america/new york`).
 *
 * @returns The zone, or `null` when `text` names none. An offset such as `+09:00` and an abbreviation such as `EST`
 *   are refused, as neither follows daylight saving time.
 */
export function parseTimeZone(text: string): TimeZone | null {
	const name = text.trim().replace(/\s+/g, "_");
	if (name.toUpperCase() !== "UTC" && !/^[A-Za-z]+\//.test(name)) {
		return null;
	}
	try {
		return new Intl.DateTimeFormat("en-US", {
			timeZone: name,
		}).resolvedOptions().timeZone;
	} catch {
		return null;
	}
}

/** Returns how far `zone` is ahead of UTC at the instant `at`, in milliseconds. */
export function zoneOffset(at: number, zone: TimeZone): number {
	let formatter = formatters.get(zone);
	if (formatter === undefined) {
		formatter = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			calendar: "gregory",
			numberingSystem: "latn",
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
		formatters.set(zone, formatter);
	}
	const parts = new Map(
		formatter.formatToParts(at).map(({ type, value }) => [type, Number(value)]),
	);
	const part = (type: Intl.DateTimeFormatPartTypes) => parts.get(type) ?? 0;
	const local = Date.UTC(
		part("year"),
		part("month") - 1,
		part("day"),
		part("hour"),
		part("minute"),
		part("second"),
	);
	return local - Math.floor(at / 1000) * 1000;
}

/** Returns a `Date` whose UTC fields read as the wall clock of `zone` at the instant `at`. */
export function localTime(at: number, zone: TimeZone): Date {
	return new Date(at + zoneOffset(at, zone));
}

/**
 * Returns the instant at which the wall clock of `zone` reads `local`, given as the Unix epoch milliseconds whose UTC
 * fields are that reading. A time the clock shows twice is its first; one it skips is moved on by what is skipped.
 */
export function instantOf(local: number, zone: TimeZone): number {
	const before = zoneOffset(local - DAY_MS, zone);
	const after = zoneOffset(local + DAY_MS, zone);
	for (const offset of [before, after]) {
		if (zoneOffset(local - offset, zone) === offset) {
			return local - offset;
		}
	}
	return local - before;
}

/** Returns the instant at which the day of `zone` containing `at` starts. */
export function dayStart(at: number, zone: TimeZone): number {
	return instantOf(localDay(at, zone), zone);
}

/** Returns the instant at which the day `days` after the one of `zone` containing `at` starts. */
export function addDays(at: number, days: number, zone: TimeZone): number {
	// A day with a change of daylight saving time is not 24 hours long, so days are counted on the wall clock.
	return instantOf(localDay(at, zone) + days * DAY_MS, zone);
}

/** Returns the instant at which the clock of `zone` reads `timeOfDay` (milliseconds past midnight) on the day of `at`. */
export function timeOnDay(
	at: number,
	timeOfDay: number,
	zone: TimeZone,
): number {
	return instantOf(localDay(at, zone) + timeOfDay, zone);
}

/**
 * Reads `YYYY-MM-DD` as a day of `zone`.
 *
 * @returns The instant the day starts, or `null` when `text` is not such a date or names no real day.
 */
export function parseDay(text: string, zone: TimeZone): number | null {
	const local = localDate(text);
	return local === null ? null : instantOf(local, zone);
}

/** Formats the day of `zone` containing `at` as `YYYY-MM-DD`. */
export function formatDay(at: number, zone: TimeZone): string {
	return localTime(at, zone).toISOString().slice(0, 10);
}

/** Returns the date `days` after `date` (`YYYY-MM-DD`), or `date` itself when it is not a date. */
export function shiftDate(date: string, days: number): string {
	const local = localDate(date);
	return local === null
		? date
		: new Date(local + days * DAY_MS).toISOString().slice(0, 10);
}

/** Formats `at` as ISO 8601 with the offset of `zone`, e.g. `2026-12-10T10:00:00+09:00`. */
export function formatDateTime(at: number, zone: TimeZone): string {
	const offset = zoneOffset(at, zone);
	const minutes = Math.abs(Math.round(offset / MINUTE_MS));
	const two = (value: number) => String(value).padStart(2, "0");
	return `${localTime(at, zone).toISOString().slice(0, 19)}${offset < 0 ? "-" : "+"}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** Formats the time of day of `zone` at `at` as `HH:mm`. */
export function formatClock(at: number, zone: TimeZone): string {
	return localTime(at, zone).toISOString().slice(11, 16);
}

/**
 * Returns the ISO 8601 instant `instant` as a minute in `zone` (`YYYY-MM-DD HH:mm`), for the times tools show the
 * model; empty when `instant` is not a time.
 */
export function formatMinute(instant: string, zone: TimeZone): string {
	const at = Date.parse(instant);
	return Number.isNaN(at)
		? ""
		: localTime(at, zone).toISOString().slice(0, 16).replace("T", " ");
}

/** Returns what people are shown `zone` as: `JST` for {@link DEFAULT_TIME_ZONE}, else its name. */
export function zoneLabel(zone: TimeZone): string {
	return zone === DEFAULT_TIME_ZONE ? "JST" : zone;
}

/** Returns what follows a time on a card several people read: the zone, or nothing in {@link DEFAULT_TIME_ZONE}. */
export function zoneSuffix(zone: TimeZone, locale: Locale): string {
	if (zone === DEFAULT_TIME_ZONE) {
		return "";
	}
	return locale === "ja" ? `（${zone}）` : ` (${zone})`;
}

function localDay(at: number, zone: TimeZone): number {
	return Math.floor(localTime(at, zone).getTime() / DAY_MS) * DAY_MS;
}

function localDate(text: string): number | null {
	const match = DATE.exec(text.trim());
	if (match === null) {
		return null;
	}
	const [year, month, day] = match.slice(1).map(Number);
	const utc = new Date(Date.UTC(year, month - 1, day));
	return utc.getUTCFullYear() === year &&
		utc.getUTCMonth() === month - 1 &&
		utc.getUTCDate() === day
		? utc.getTime()
		: null;
}
