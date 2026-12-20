import type { CalendarChangePost } from "../../calendar-changes/card";
import type {
	CalendarChangeDesk,
	CalendarChangeProposal,
	NewCalendarChange,
} from "../../calendar-changes/desk";
import { calendarChangeWords } from "../../calendar-changes/messages";
import type { CalendarChangeTime } from "../../calendar-changes/store";
import { PRIMARY_CALENDAR_ID } from "../../google/calendar-events";
import type { Locale } from "../../i18n/locale";
import {
	addDays,
	dayStart,
	formatDay,
	parseDay,
	type TimeZone,
	timeOnDay,
} from "../../i18n/time-zone";
import type { ChatUser } from "../../types";
import { ToolError } from "../errors";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const MAX_TITLE_LENGTH = 200;
export const MAX_LOCATION_LENGTH = 500;
export const MAX_DESCRIPTION_LENGTH = 4000;
// Bounds what one card proposes; an event longer than a month is more likely a misread date than meant.
export const MAX_EVENT_DAYS = 31;
/** The length of a timed event created without an end. */
export const DEFAULT_EVENT_MINUTES = 60;

/** How the `calendar` tool tells the model to write a time for its changes. */
export const TIME_DESCRIPTION =
	"In the user's time zone: YYYY-MM-DDTHH:mm for a timed event, or YYYY-MM-DD for an all-day one.";

/**
 * What the `calendar` tool's `create`, `update`, `delete` and `respond` return to the model: the card in `posts`,
 * which the conversation posts.
 */
export interface CalendarChangeToolOutput {
	status: "proposed";
	change_id: number;
	/** Tells the model that nothing is written until the user confirms on the card. */
	note: string;
	posts: CalendarChangePost[];
}

/** The desk the `calendar` tool's changes are proposed through: the thread's one `CalendarChangeDesk`. */
export type CalendarChangeProposer = Pick<CalendarChangeDesk, "propose">;

/** A time as the model writes it: an instant, or a day. */
type ParsedTime =
	| { kind: "instant"; at: number }
	| { kind: "day"; date: string; dayStart: number };

const INSTANT =
	/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::00)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * Reads `value` as `YYYY-MM-DDTHH:mm` (seconds `:00` and an offset allowed, as `calendar`'s `list` writes them) or
 * `YYYY-MM-DD`, both in `zone` unless an offset is given.
 *
 * @throws {ToolError} When it is neither.
 */
function requireTime(
	value: unknown,
	locale: Locale,
	zone: TimeZone,
): ParsedTime {
	const words = calendarChangeWords(locale);
	const invalid = () => new ToolError(words.timeInvalid(JSON.stringify(value)));
	if (typeof value !== "string") {
		throw invalid();
	}
	const text = value.trim();
	const match = INSTANT.exec(text);
	if (match !== null) {
		const [, date, hour, minute, offset] = match;
		const day = parseDay(date, zone);
		const hours = Number(hour);
		const minutes = Number(minute);
		if (day === null || hours > 23 || minutes > 59) {
			throw invalid();
		}
		return {
			kind: "instant",
			at:
				offset === undefined
					? timeOnDay(day, (hours * 60 + minutes) * MINUTE_MS, zone)
					: Date.parse(`${date}T${hour}:${minute}:00${offset}`),
		};
	}
	const dayStart = parseDay(text, zone);
	if (dayStart === null) {
		throw invalid();
	}
	return { kind: "day", date: formatDay(dayStart, zone), dayStart };
}

/**
 * Reads the time of an event from `start` and `end` (in `zone`). A timed event without `end` lasts
 * {@link DEFAULT_EVENT_MINUTES}; an all-day one without `end` is the day of `start`. An all-day `end` is the last
 * day, inclusive, as `calendar`'s `list` shows it.
 *
 * @throws {ToolError} When either cannot be read, they are of different kinds, the end is not after the start, or
 *   the event spans more than {@link MAX_EVENT_DAYS} days.
 * @feature calendar
 */
export function requireEventTime(
	start: unknown,
	end: unknown,
	locale: Locale,
	zone: TimeZone,
): CalendarChangeTime {
	const words = calendarChangeWords(locale);
	const from = requireTime(start, locale, zone);
	const to = isBlank(end) ? null : requireTime(end, locale, zone);
	if (to !== null && to.kind !== from.kind) {
		throw new ToolError(words.timeMixed);
	}
	let span: { from: number; to: number };
	let time: CalendarChangeTime;
	if (from.kind === "instant") {
		const endAt =
			to?.kind === "instant"
				? to.at
				: from.at + DEFAULT_EVENT_MINUTES * MINUTE_MS;
		span = { from: from.at, to: endAt };
		time = { start: from.at, end: endAt };
	} else {
		const lastDay = to?.kind === "day" ? to.dayStart : from.dayStart;
		span = { from: from.dayStart, to: addDays(lastDay, 1, zone) };
		time = {
			startDate: from.date,
			endDate: formatDay(addDays(lastDay, 1, zone), zone),
		};
	}
	if (span.to <= span.from) {
		throw new ToolError(words.timeReversed(String(start), String(end)));
	}
	if (
		span.to - span.from > MAX_EVENT_DAYS * DAY_MS &&
		span.to > addDays(span.from, MAX_EVENT_DAYS, zone)
	) {
		throw new ToolError(words.timeTooLong(MAX_EVENT_DAYS));
	}
	return time;
}

/**
 * Whether `time` starts before `now`: a timed event before the instant, an all-day one on a day of `zone` before
 * today.
 */
export function startsInPast(
	time: CalendarChangeTime,
	now: number,
	zone: TimeZone,
): boolean {
	if ("startDate" in time) {
		const day = parseDay(time.startDate, zone);
		return day !== null && day < dayStart(now, zone);
	}
	return time.start < now;
}

/**
 * Reads an event's title, trimmed.
 *
 * @throws {ToolError} When it is empty or longer than {@link MAX_TITLE_LENGTH}.
 */
export function requireTitle(value: unknown, locale: Locale): string {
	const words = calendarChangeWords(locale);
	const title = typeof value === "string" ? value.trim() : "";
	if (title === "") {
		throw new ToolError(words.titleEmpty);
	}
	if (title.length > MAX_TITLE_LENGTH) {
		throw new ToolError(words.titleTooLong(MAX_TITLE_LENGTH));
	}
	return title;
}

/**
 * Reads an optional text field (`location`, `description`), trimmed; `undefined` when absent. An empty string is
 * kept, which clears the field on an update.
 *
 * @throws {ToolError} When it is longer than `max`.
 */
export function optionalText(
	value: unknown,
	field: string,
	max: number,
	locale: Locale,
): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const text = value.trim();
	if (text.length > max) {
		throw new ToolError(calendarChangeWords(locale).textTooLong(field, max));
	}
	return text;
}

/**
 * Reads the event an operation acts on: its `event_id`, and its `calendar_id`, the primary calendar when absent.
 *
 * @throws {ToolError} When `event_id` is empty.
 */
export function requireEventRef(
	input: { event_id?: unknown; calendar_id?: unknown },
	locale: Locale,
): { eventId: string; calendarId: string } {
	const words = calendarChangeWords(locale);
	const eventId =
		typeof input.event_id === "string" ? input.event_id.trim() : "";
	if (eventId === "") {
		throw new ToolError(words.idEmpty("event_id"));
	}
	return { eventId, calendarId: calendarIdOf(input.calendar_id) };
}

/** Reads `calendar_id`, the primary calendar when absent or blank. */
export function calendarIdOf(value: unknown): string {
	return typeof value === "string" && value.trim() !== ""
		? value.trim()
		: PRIMARY_CALENDAR_ID;
}

/**
 * Proposes `change` through `desk` and returns the tool's output with the card.
 *
 * @throws {ToolError} When the desk refused: `final` but for an event not found, which the model can look up
 *   again with `calendar`'s `list`.
 */
export async function proposeChange(
	desk: CalendarChangeProposer,
	requester: ChatUser,
	change: NewCalendarChange,
	locale: Locale,
	zone: TimeZone,
): Promise<CalendarChangeToolOutput> {
	const proposal = await desk.propose(requester, change, zone);
	if (proposal.kind === "refused") {
		throw refusalError(proposal, change, locale);
	}
	return {
		status: "proposed",
		change_id: proposal.change.id,
		note: "The card asks the user to confirm; nothing is written until they press it. Do not repeat its contents.",
		posts: [{ kind: "calendar_change", change: proposal.change }],
	};
}

function refusalError(
	proposal: Extract<CalendarChangeProposal, { kind: "refused" }>,
	change: NewCalendarChange,
	locale: Locale,
): ToolError {
	const words = calendarChangeWords(locale);
	switch (proposal.refusal) {
		case "not_linked":
			return new ToolError(words.notLinked, { final: true });
		case "read_failed":
			return new ToolError(words.readFailed, { final: true });
		case "not_found":
			return new ToolError(
				words.eventNotFound("eventId" in change ? change.eventId : ""),
			);
		case "not_organizer":
			return new ToolError(
				change.operation === "delete"
					? words.notOrganizerDelete
					: words.notOrganizerUpdate,
				{ final: true },
			);
		case "not_attendee":
			return new ToolError(words.notAttendee, { final: true });
		case "organizer_self":
			return new ToolError(words.organizerResponds, { final: true });
	}
}

/** Whether an optional field was left out: absent, `null` or blank. */
export function isBlank(value: unknown): boolean {
	return (
		value === undefined ||
		value === null ||
		(typeof value === "string" && value.trim() === "")
	);
}
