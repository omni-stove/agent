import holidayJp from "@holiday-jp/holiday_jp";
import { DEFAULT_TIME_ZONE, localTime, type TimeZone } from "../i18n/time-zone";

/**
 * Tells whether the day `date` falls on in `zone` is a day off: a national holiday, including substitute
 * holidays and citizens' holidays, or the year-end break from December 29 to January 3. Weekends are not counted;
 * the callers' schedules already leave them out.
 *
 * Used to skip the weekday-morning posts on a day off, and to find the previous weekday morning they sum up from.
 *
 * @param date An instant; only its calendar day in `zone` matters.
 * @param zone Defaults to JST.
 * @returns Whether that day is a day off in Japan.
 */
export function isJapaneseDayOff(
	date: Date,
	zone: TimeZone = DEFAULT_TIME_ZONE,
): boolean {
	const local = localTime(date.getTime(), zone);
	const year = local.getUTCFullYear();
	const month = local.getUTCMonth() + 1;
	const day = local.getUTCDate();
	if ((month === 12 && day >= 29) || (month === 1 && day <= 3)) {
		return true;
	}
	// holiday_jp reads the day from the date's local-time fields, and the local time zone differs between Workers
	// (UTC) and the machines the tests run on.
	return holidayJp.isHoliday(new Date(year, month - 1, day));
}
