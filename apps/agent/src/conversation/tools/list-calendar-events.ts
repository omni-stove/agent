import {
	type Agenda,
	type AgendaEvent,
	type AttendeeResponse,
	calendarNameMatches,
	type GoogleCalendarAgenda,
	GoogleCalendarAgendaError,
} from "../../google/calendar-agenda";
import { canEditCalendar } from "../../google/calendar-list";
import type { Locale } from "../../i18n/locale";
import {
	addDays,
	dayStart,
	formatDateTime,
	formatDay,
	parseDay,
	shiftDate,
	type TimeZone,
} from "../../i18n/time-zone";
import type { MeetingRange } from "../../meetings/slots";
import { ReferenceReadError } from "../../references/types";
import type { ToolContext } from "../../types";
import { ToolError } from "../errors";
import { listCalendarEventsWords } from "./list-calendar-events-messages";

// Bounds the events.list range Google is asked for.
export const MAX_RANGE_DAYS = 31;
// Every event goes into each later round of the turn; a month of a busy calendar would push the turn's cost up.
export const MAX_EVENTS = 100;

/** The input of the `calendar` tool's `list`, as the model sends it. */
export interface ListCalendarEventsInput {
	/** `YYYY-MM-DD` in the user's time zone, inclusive. */
	date_from?: string;
	date_to?: string;
	/** Part of the name of the calendar to read; every calendar when absent. */
	calendar?: string;
}

/**
 * An event as the model is shown it.
 *
 * A timed event has `start` and `end` as ISO 8601 in the user's time zone (`2026-12-10T10:00:00+09:00`); an all-day one has them
 * as the first and the last day (`YYYY-MM-DD`, both inclusive).
 */
export interface ShownCalendarEvent {
	/** Calendar's event id, which with `calendar_id` names the event to the operations that change it. */
	id: string;
	calendar_id: string;
	/** The name of the calendar the event is on. */
	calendar: string;
	/** Whether the user may change the events of that calendar (they write to or own it). */
	can_edit: boolean;
	title: string;
	start: string;
	end: string;
	all_day: boolean;
	location?: string;
	meet_link?: string;
	/** The event's page in Google Calendar. */
	link?: string;
	/** Whether the user organizes the event. */
	organizer_self: boolean;
	/** The user's answer to the event's invitation; absent when it is not an invitation to them. */
	my_response?: AttendeeResponse;
	/** The number of guests, the user among them. */
	attendee_count: number;
	/** The files attached to the event, such as a meeting's notes and transcript; absent when it has none. */
	attachments?: { title: string; url: string }[];
}

/** What the `calendar` tool's `list` returns to the model. */
export interface ListCalendarEventsOutput {
	/** The days read, in the user's time zone, both inclusive. */
	period: { from: string; to: string };
	/** Earliest start first; those that began before the period but overlap it are included. */
	events: ShownCalendarEvent[];
	/** `true` when the period has more events than are shown. */
	truncated: boolean;
	/**
	 * Present when only the primary calendar could be read: it asks the user to link Google again to read their
	 * other calendars too.
	 */
	note?: string;
}

/** What {@link listCalendarEvents} needs. */
export interface ListCalendarEventsDeps {
	/** Reads the requester's calendars (`googleCalendarAgendaFor`). */
	agenda: Pick<GoogleCalendarAgenda, "listEvents">;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Reads the events of the requester's own Google Calendars over a span of days (today when none is given):
 * every calendar they show in Google Calendar, or the one whose name contains `calendar`. While their link may not
 * read the calendar list, only the primary calendar is read and the output's `note` asks them to link Google again.
 * The `list` operation of the `calendar` tool runs it; it reads only the requester's calendars and writes nothing.
 *
 * @returns The period read and its events, earliest first, at most {@link MAX_EVENTS}.
 * @throws {ToolError} When a date or the calendar's name cannot be read, the period is reversed or longer than
 *   {@link MAX_RANGE_DAYS} days, no calendar has that name, or Google is not linked or failed (final).
 * @throws {ReferenceReadError} When the Google link was lost or its token could not be refreshed.
 * @feature calendar
 */
export async function listCalendarEvents(
	deps: ListCalendarEventsDeps,
	input: ListCalendarEventsInput,
	context: Pick<ToolContext, "user" | "locale" | "timeZone">,
): Promise<ListCalendarEventsOutput> {
	const { locale, timeZone, user } = context;
	const words = listCalendarEventsWords(locale);
	const range = requireRange(input, (deps.now ?? Date.now)(), locale, timeZone);
	const calendar = requireCalendar(input.calendar, locale);
	let agenda: Agenda | null;
	try {
		agenda = await deps.agenda.listEvents(
			user,
			range,
			MAX_EVENTS,
			calendar === undefined ? {} : { calendar },
		);
	} catch (error) {
		if (!(error instanceof GoogleCalendarAgendaError)) {
			throw error;
		}
		// Its reason (the link was lost, Google's token endpoint failed) is already written for the user.
		if (error.cause instanceof ReferenceReadError) {
			throw error.cause;
		}
		console.error("reading the Google Calendar events failed", error);
		throw new ToolError(words.failed, { final: true });
	}
	if (agenda === null) {
		throw new ToolError(words.notLinked, { final: true });
	}
	if (
		calendar !== undefined &&
		!agenda.calendars.some((each) => calendarNameMatches(each.name, calendar))
	) {
		// Only the primary calendar could be looked at; another name will not match until the user links again.
		if (agenda.primaryOnly) {
			throw new ToolError(words.calendarPrimaryOnly(calendar), {
				final: true,
			});
		}
		throw new ToolError(
			words.calendarNotFound(
				calendar,
				agenda.calendars.map((each) => each.name),
			),
		);
	}
	const output: ListCalendarEventsOutput = {
		period: {
			from: formatDay(range.from, timeZone),
			to: formatDay(range.to - 1, timeZone),
		},
		events: agenda.events.map((event) => showEvent(event, locale, timeZone)),
		truncated: agenda.truncated,
	};
	if (agenda.primaryOnly) {
		output.note = words.primaryOnly;
	}
	return output;
}

function showEvent(
	event: AgendaEvent,
	locale: Locale,
	timeZone: TimeZone,
): ShownCalendarEvent {
	const about = {
		id: event.id,
		calendar_id: event.calendarId,
		calendar: event.calendarName,
		can_edit: canEditCalendar(event.calendarAccessRole),
		title: event.title,
		organizer_self: event.organizerSelf,
		attendee_count: event.attendeeCount,
	};
	const shown: ShownCalendarEvent = event.allDay
		? {
				...about,
				start: event.startDate,
				end: lastDay(event.endDate),
				all_day: true,
			}
		: {
				...about,
				start: formatDateTime(event.start, timeZone),
				end: formatDateTime(event.end, timeZone),
				all_day: false,
			};
	if (shown.title.trim() === "") {
		shown.title = listCalendarEventsWords(locale).untitled;
	}
	if (event.location !== undefined) {
		shown.location = event.location;
	}
	if (event.meetLink !== undefined) {
		shown.meet_link = event.meetLink;
	}
	if (event.htmlLink !== undefined) {
		shown.link = event.htmlLink;
	}
	if (event.myResponse !== undefined) {
		shown.my_response = event.myResponse;
	}
	if (event.attachments !== undefined && event.attachments.length > 0) {
		shown.attachments = event.attachments.map(({ title, url }) => ({
			title,
			url,
		}));
	}
	return shown;
}

/** Returns the day before Google's exclusive end date of an all-day event, so that both ends are inclusive. */
function lastDay(endDate: string): string {
	return shiftDate(endDate, -1);
}

function requireDate(
	value: unknown,
	locale: Locale,
	zone: TimeZone,
): number | null {
	const blank = typeof value === "string" && value.trim() === "";
	if (value === undefined || blank) {
		return null;
	}
	const day = typeof value === "string" ? parseDay(value, zone) : null;
	if (day === null) {
		throw new ToolError(
			listCalendarEventsWords(locale).dateInvalid(JSON.stringify(value)),
		);
	}
	return day;
}

function requireCalendar(value: unknown, locale: Locale): string | undefined {
	const blank = typeof value === "string" && value.trim() === "";
	if (value === undefined || blank) {
		return undefined;
	}
	if (typeof value !== "string") {
		throw new ToolError(
			listCalendarEventsWords(locale).calendarInvalid(JSON.stringify(value)),
		);
	}
	return value.trim();
}

function requireRange(
	input: ListCalendarEventsInput,
	now: number,
	locale: Locale,
	zone: TimeZone,
): MeetingRange {
	const words = listCalendarEventsWords(locale);
	const from =
		requireDate(input.date_from, locale, zone) ?? dayStart(now, zone);
	const to = requireDate(input.date_to, locale, zone);
	const range = { from, to: addDays(to ?? from, 1, zone) };
	if (range.to <= range.from) {
		throw new ToolError(
			words.rangeReversed(
				formatDay(range.from, zone),
				formatDay(to ?? 0, zone),
			),
		);
	}
	if (range.to > addDays(range.from, MAX_RANGE_DAYS, zone)) {
		throw new ToolError(words.rangeTooLong(MAX_RANGE_DAYS));
	}
	return range;
}
