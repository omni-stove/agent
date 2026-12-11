import {
	type AgendaEvent,
	type AttendeeResponse,
	type GoogleCalendarAgenda,
	GoogleCalendarAgendaError,
} from "../../google/calendar-agenda";
import type { Locale } from "../../i18n/locale";
import {
	formatJstDate,
	formatJstDateTime,
	jstDayStart,
	type MeetingRange,
	parseJstDate,
} from "../../meetings/slots";
import { ReferenceReadError } from "../../references/types";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { listCalendarEventsWords } from "./list-calendar-events-messages";

const DAY_MS = 24 * 60 * 60 * 1000;
// Bounds the events.list range Google is asked for.
export const MAX_RANGE_DAYS = 31;
// Every event goes into each later round of the turn; a month of a busy calendar would push the turn's cost up.
export const MAX_EVENTS = 100;

/** The input of `list_calendar_events`, as the model sends it. */
export interface ListCalendarEventsInput {
	/** `YYYY-MM-DD` in JST, inclusive. */
	date_from?: string;
	date_to?: string;
}

/**
 * An event as the model is shown it.
 *
 * A timed event has `start` and `end` as ISO 8601 in JST (`2026-12-10T10:00:00+09:00`); an all-day one has them
 * as the first and the last day (`YYYY-MM-DD`, both inclusive).
 */
export interface ShownCalendarEvent {
	/** Calendar's event id, which with `calendar_id` names the event to the tools that change it. */
	id: string;
	calendar_id: string;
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
}

/** What `list_calendar_events` returns to the model. */
export interface ListCalendarEventsOutput {
	/** The days read, in JST, both inclusive. */
	period: { from: string; to: string };
	/** Earliest start first; those that began before the period but overlap it are included. */
	events: ShownCalendarEvent[];
	/** `true` when the period has more events than are shown. */
	truncated: boolean;
}

/**
 * Builds the conversation tool `list_calendar_events`, with which a user has the agent read the events of their
 * own primary Google Calendar over a span of JST days (today when none is given). It reads only the requester's
 * calendar; finding times others are free is `find_meeting_slots`'s.
 *
 * @param deps `agenda` reads the calendar (`googleCalendarAgendaFor`); `now` defaults to `Date.now`.
 */
export function listCalendarEventsTool(deps: {
	agenda: Pick<GoogleCalendarAgenda, "listEvents">;
	now?: () => number;
}): ConversationTool<ListCalendarEventsInput, ListCalendarEventsOutput> {
	const now = deps.now ?? Date.now;
	return {
		name: "list_calendar_events",
		description: [
			"Read the events of the user's own Google Calendar over a span of days (JST): title, start and end, whether all-day, place, Meet link and the event's link.",
			"Only the user's calendar is read; to find times when several people are free, use find_meeting_slots instead.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				date_from: {
					type: "string",
					description:
						"YYYY-MM-DD (JST). Omit both dates for today; give only this for that one day.",
				},
				date_to: {
					type: "string",
					description: `YYYY-MM-DD (JST), inclusive; given alone, the period starts today. At most ${MAX_RANGE_DAYS} days.`,
				},
			},
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const words = listCalendarEventsWords(locale);
			const range = requireRange(input, now(), locale);
			let agenda: Awaited<ReturnType<GoogleCalendarAgenda["listEvents"]>>;
			try {
				agenda = await deps.agenda.listEvents(user, range, MAX_EVENTS);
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
			return {
				period: {
					from: formatJstDate(range.from),
					to: formatJstDate(range.to - 1),
				},
				events: agenda.events.map((event) => showEvent(event, locale)),
				truncated: agenda.truncated,
			};
		},
	};
}

function showEvent(event: AgendaEvent, locale: Locale): ShownCalendarEvent {
	const about = {
		id: event.id,
		calendar_id: event.calendarId,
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
				start: formatJstDateTime(event.start),
				end: formatJstDateTime(event.end),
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
	return shown;
}

/** Returns the day before Google's exclusive end date of an all-day event, so that both ends are inclusive. */
function lastDay(endDate: string): string {
	const end = parseJstDate(endDate);
	return end === null ? endDate : formatJstDate(end - DAY_MS);
}

function requireDate(value: unknown, locale: Locale): number | null {
	const blank = typeof value === "string" && value.trim() === "";
	if (value === undefined || blank) {
		return null;
	}
	const day = typeof value === "string" ? parseJstDate(value) : null;
	if (day === null) {
		throw new ToolError(
			listCalendarEventsWords(locale).dateInvalid(JSON.stringify(value)),
		);
	}
	return day;
}

function requireRange(
	input: ListCalendarEventsInput,
	now: number,
	locale: Locale,
): MeetingRange {
	const words = listCalendarEventsWords(locale);
	const from = requireDate(input.date_from, locale) ?? jstDayStart(now);
	const to = requireDate(input.date_to, locale);
	const range = { from, to: (to ?? from) + DAY_MS };
	if (range.to <= range.from) {
		throw new ToolError(
			words.rangeReversed(formatJstDate(range.from), formatJstDate(to ?? 0)),
		);
	}
	if (range.to - range.from > MAX_RANGE_DAYS * DAY_MS) {
		throw new ToolError(words.rangeTooLong(MAX_RANGE_DAYS));
	}
	return range;
}
