const HOUR_MS = 60 * 60 * 1000;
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
