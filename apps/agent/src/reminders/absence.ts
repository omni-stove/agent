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
 */
export function judgeAbsence(
	input: {
		busy: readonly BusyInterval[];
		dueAt: number;
		now: number;
	},
	locale: Locale,
): AbsenceJudgement {
	const horizon = input.dueAt + ABSENCE_HORIZON_MS;
	const absent = (day: BusinessDay) =>
		day.closes <= horizon &&
		input.busy.some(
			(interval) => interval.start <= day.opens && interval.end >= day.closes,
		);

	let postponeTo: number | null = null;
	let day = businessDay(input.dueAt);
	if (absent(day)) {
		do {
			day = nextBusinessDay(day);
		} while (absent(day));
		postponeTo = day.opens;
	}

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

function nextBusinessDay(day: BusinessDay): BusinessDay {
	return businessDay(day.opens + DAY_MS);
}
