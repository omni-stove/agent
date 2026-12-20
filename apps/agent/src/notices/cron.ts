import { instantOf, localTime, type TimeZone } from "../i18n/time-zone";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// The longest wait between two matching days: a rule for February 29 skips 2100, which is not a leap year.
const MAX_SEARCH_DAYS = 8 * 366 + 1;

const MONTH_NAMES = [
	"jan",
	"feb",
	"mar",
	"apr",
	"may",
	"jun",
	"jul",
	"aug",
	"sep",
	"oct",
	"nov",
	"dec",
];
const WEEKDAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * A five-field cron rule read by {@link parseCron}, in the zone it was given in. Each set holds the values its field allows; weekdays are
 * 0 (Sunday) to 6. When both the day of the month and the weekday are restricted (neither starts with `*`), a day
 * matches if either does, as in Vixie cron.
 */
export interface CronRule {
	minutes: ReadonlySet<number>;
	hours: ReadonlySet<number>;
	days: ReadonlySet<number>;
	months: ReadonlySet<number>;
	weekdays: ReadonlySet<number>;
	daysRestricted: boolean;
	weekdaysRestricted: boolean;
}

interface FieldSpec {
	min: number;
	max: number;
	names?: readonly string[];
	/** The first value `names` stands for. */
	nameBase?: number;
}

const FIELDS: readonly FieldSpec[] = [
	{ min: 0, max: 59 },
	{ min: 0, max: 23 },
	{ min: 1, max: 31 },
	{ min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 },
	// 7 is accepted for Sunday, as most crons do, and folded into 0.
	{ min: 0, max: 7, names: WEEKDAY_NAMES, nameBase: 0 },
];

/**
 * Reads a five-field cron rule (`minute hour day-of-month month weekday`), as the conversation model writes the
 * recurring reminders a user asks for, e.g. `0 17 * * 5` for every Friday at 17:00. Each field takes `*`,
 * numbers, ranges `a-b`, steps `*\/n` and `a-b/n`, and comma-separated lists of them; the month and weekday also
 * take English abbreviations (`jan`, `mon`).
 *
 * @returns The rule, or `null` if `text` is not one (a wrong number of fields, a value out of range, a step of 0).
 */
export function parseCron(text: string): CronRule | null {
	const parts = text.trim().split(/\s+/);
	if (parts.length !== FIELDS.length) {
		return null;
	}
	const sets: Set<number>[] = [];
	for (const [index, spec] of FIELDS.entries()) {
		const values = parseField(parts[index] ?? "", spec);
		if (values === null) {
			return null;
		}
		sets.push(values);
	}
	const [minutes, hours, days, months, weekdays] = sets as [
		Set<number>,
		Set<number>,
		Set<number>,
		Set<number>,
		Set<number>,
	];
	if (weekdays.delete(7)) {
		weekdays.add(0);
	}
	return {
		minutes,
		hours,
		days,
		months,
		weekdays,
		daysRestricted: !(parts[2] ?? "").startsWith("*"),
		weekdaysRestricted: !(parts[4] ?? "").startsWith("*"),
	};
}

/**
 * Returns whether `rule` can fire twice within an hour, which recurring reminders are refused for. Two times with
 * the same minute are at least an hour apart, so that is the case exactly when the minute field allows more than
 * one value.
 */
export function firesMoreThanHourly(rule: CronRule): boolean {
	return rule.minutes.size > 1;
}

/**
 * Returns the first time after `after` that `rule` fires, reading the rule in `zone`. Holidays are not skipped.
 *
 * @param after Unix epoch milliseconds; the result is strictly later.
 * @returns Unix epoch milliseconds at a whole minute, or `null` if the rule never fires (e.g. `0 9 31 2 *`).
 */
export function nextCronTime(
	rule: CronRule,
	after: number,
	zone: TimeZone,
): number | null {
	const local = localTime(after, zone).getTime();
	const firstDay = local - mod(local, DAY_MS);
	const hours = [...rule.hours].sort((a, b) => a - b);
	const minutes = [...rule.minutes].sort((a, b) => a - b);
	for (let offset = 0; offset <= MAX_SEARCH_DAYS; offset++) {
		const dayStart = firstDay + offset * DAY_MS;
		const day = new Date(dayStart);
		if (
			!rule.months.has(day.getUTCMonth() + 1) ||
			!dayMatches(rule, day.getUTCDate(), day.getUTCDay())
		) {
			continue;
		}
		for (const hour of hours) {
			for (const minute of minutes) {
				const at = instantOf(
					dayStart + hour * HOUR_MS + minute * MINUTE_MS,
					zone,
				);
				if (at > after) {
					return at;
				}
			}
		}
	}
	return null;
}

function dayMatches(rule: CronRule, date: number, weekday: number): boolean {
	const byDate = rule.days.has(date);
	const byWeekday = rule.weekdays.has(weekday);
	if (rule.daysRestricted && rule.weekdaysRestricted) {
		return byDate || byWeekday;
	}
	return byDate && byWeekday;
}

function parseField(text: string, spec: FieldSpec): Set<number> | null {
	const values = new Set<number>();
	for (const item of text.split(",")) {
		const [range, stepText, ...rest] = item.split("/");
		if (range === undefined || rest.length > 0) {
			return null;
		}
		let step = 1;
		if (stepText !== undefined) {
			if (!/^\d+$/.test(stepText)) {
				return null;
			}
			step = Number(stepText);
			if (step === 0) {
				return null;
			}
		}
		let low: number;
		let high: number;
		if (range === "*") {
			low = spec.min;
			high = spec.max;
		} else {
			const bounds = range.split("-");
			if (bounds.length > 2) {
				return null;
			}
			const first = fieldValue(bounds[0] ?? "", spec);
			const last =
				bounds.length === 2 ? fieldValue(bounds[1] ?? "", spec) : first;
			if (first === null || last === null || first > last) {
				return null;
			}
			low = first;
			// `5/15` means from 5 to the end of the field, stepping by 15.
			high = bounds.length === 1 && stepText !== undefined ? spec.max : last;
		}
		for (let value = low; value <= high; value += step) {
			values.add(value);
		}
	}
	return values.size === 0 ? null : values;
}

function fieldValue(text: string, spec: FieldSpec): number | null {
	if (/^\d+$/.test(text)) {
		const value = Number(text);
		return value >= spec.min && value <= spec.max ? value : null;
	}
	const index = spec.names?.indexOf(text.toLowerCase()) ?? -1;
	return index === -1 ? null : index + (spec.nameBase ?? 0);
}

function mod(value: number, divisor: number): number {
	return ((value % divisor) + divisor) % divisor;
}
