import type { BusyInterval } from "../google/calendar";
import type { Locale } from "../i18n/locale";
import { remindersWords } from "./messages";
import { type BusinessDay, businessDay, jstDateLabel } from "./schedule";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far past a reminder's due time the calendar is read: absences beyond it are not known. */
export const ABSENCE_HORIZON_MS = 14 * DAY_MS;

/** How many business days in a row, from today, the requester must be away before a handover is suggested. */
const HANDOVER_AFTER_DAYS = 2;

/** What {@link judgeAbsence} decides for a reminder. */
export interface AbsenceJudgement {
	/**
	 * 9:00 JST (Unix epoch milliseconds) of the first business day after the absence the due time falls in, or
	 * `null` when the requester is not away on the due time's day and the reminder stays as it is.
	 */
	postponeTo: number | null;
	/** The sentence suggesting a handover, for the thread, or `null` when none is suggested. */
	handover: string | null;
}

/**
 * Returns the range to read busy intervals over (with `GoogleCalendar.busyIntervals`) for
 * {@link judgeAbsence}: from the opening of today's (or the due day's, if earlier) business day to
 * {@link ABSENCE_HORIZON_MS} after the due time.
 *
 * @param dueAt When the reminder is due, in Unix epoch milliseconds.
 * @param now Unix epoch milliseconds.
 */
export function absenceWindow(
	dueAt: number,
	now: number,
): { from: number; to: number } {
	return {
		from: Math.min(businessDay(now).opens, businessDay(dueAt).opens),
		to: dueAt + ABSENCE_HORIZON_MS,
	};
}

/**
 * Decides from the requester's busy intervals whether a reminder should wait for them to be back, and whether
 * to suggest handing the work over.
 *
 * A business day (weekdays 9:00–18:00 JST, see `businessDay`; holidays are not considered) is an absence when a
 * single busy interval covers all of it, as an all-day event or a multi-day leave does. Meetings that leave any
 * gap do not make one, nor do several intervals that only together cover the day. Days that end later than
 * {@link ABSENCE_HORIZON_MS} after `dueAt` count as present, since the calendar is not read that far.
 *
 * - When the business day of `dueAt` (the following weekday's if it is a weekend) is an absence,
 *   `postponeTo` is the opening of the first business day after it that is not.
 * - When the requester is away for {@link HANDOVER_AFTER_DAYS} or more business days in a row starting today
 *   (the business day of `now`), `handover` says until which day and how to ask for a handover.
 *
 * @param input `busy` over at least {@link absenceWindow}, in any order; `dueAt` and `now` in Unix epoch
 *   milliseconds.
 * @param locale The thread's language, which `handover` is written in.
 * @feature reminder
 */
export function judgeAbsence(
	input: {
		busy: readonly BusyInterval[];
		dueAt: number;
		now: number;
	},
	locale: Locale,
): AbsenceJudgement {
	const absent = (day: BusinessDay) =>
		awayOn(day, input.busy, input.dueAt + ABSENCE_HORIZON_MS);
	const postponeTo = firstDayBack(input.dueAt, absent);

	let away = 0;
	let lastAway: BusinessDay | null = null;
	for (let today = businessDay(input.now); absent(today); ) {
		away += 1;
		lastAway = today;
		today = nextBusinessDay(today);
	}
	const handover =
		lastAway !== null && away >= HANDOVER_AFTER_DAYS
			? remindersWords(locale).awayUntil(jstDateLabel(lastAway.opens, locale))
			: null;

	return { postponeTo, handover };
}

/**
 * Decides whether a reminder for several people should wait until one of them is back: the same as
 * {@link judgeAbsence}'s `postponeTo`, except that a business day is an absence only when every one of them is away
 * on it.
 *
 * @param input `busy` holds each person's busy intervals over at least {@link absenceWindow}, one array per person
 *   whose calendar could be read; people without a calendar are left out. `dueAt` and `now` in Unix epoch
 *   milliseconds.
 * @returns 9:00 JST (Unix epoch milliseconds) of the first business day after the absence the due time falls in, or
 *   `null` when someone is present on the due time's day or `busy` is empty.
 */
export function judgeSharedAbsence(input: {
	busy: readonly (readonly BusyInterval[])[];
	dueAt: number;
	now: number;
}): number | null {
	if (input.busy.length === 0) {
		return null;
	}
	const horizon = input.dueAt + ABSENCE_HORIZON_MS;
	return firstDayBack(input.dueAt, (day) =>
		input.busy.every((busy) => awayOn(day, busy, horizon)),
	);
}

/** Whether one busy interval covers all of `day`; days ending after `horizon` are not known and count as present. */
function awayOn(
	day: BusinessDay,
	busy: readonly BusyInterval[],
	horizon: number,
): boolean {
	return (
		day.closes <= horizon &&
		busy.some(
			(interval) => interval.start <= day.opens && interval.end >= day.closes,
		)
	);
}

/**
 * Returns the opening of the first business day after the absence that `dueAt`'s business day falls in, or `null`
 * when that day is not an absence.
 */
function firstDayBack(
	dueAt: number,
	absent: (day: BusinessDay) => boolean,
): number | null {
	let day = businessDay(dueAt);
	if (!absent(day)) {
		return null;
	}
	do {
		day = nextBusinessDay(day);
	} while (absent(day));
	return day.opens;
}

function nextBusinessDay(day: BusinessDay): BusinessDay {
	return businessDay(day.opens + DAY_MS);
}
