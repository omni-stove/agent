import holidayJp from "@holiday-jp/holiday_jp";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * Tells whether the day `date` falls on in Japan (JST) is a day off: a national holiday, including substitute
 * holidays and citizens' holidays, or the year-end break from December 29 to January 3. Weekends are not counted;
 * the callers' schedules already leave them out.
 *
 * Used to skip the weekday-morning posts on a day off, and to find the previous weekday morning they sum up from.
 *
 * @param date An instant; only its calendar day in JST matters.
 * @returns Whether that JST day is a day off.
 */
export function isJapaneseDayOff(date: Date): boolean {
	const jst = new Date(date.getTime() + JST_OFFSET_MS);
	const year = jst.getUTCFullYear();
	const month = jst.getUTCMonth() + 1;
	const day = jst.getUTCDate();
	if ((month === 12 && day >= 29) || (month === 1 && day <= 3)) {
		return true;
	}
	// holiday_jp reads the day from the date's local-time fields, and the local time zone differs between Workers
	// (UTC) and the machines the tests run on.
	return holidayJp.isHoliday(new Date(year, month - 1, day));
}
