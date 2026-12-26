import {
	type AgendaEvent,
	type GoogleCalendarAgenda,
	GoogleCalendarAgendaError,
} from "../google/calendar-agenda";
import type { TaskItem } from "../google/tasks";
import type { Locale } from "../i18n/locale";
import {
	addDays,
	dayStart,
	formatClock,
	formatDay,
	type TimeZone,
} from "../i18n/time-zone";
import { dateLabel } from "../reminders/schedule";
import type { ChatUser } from "../types";
import { noticeWords } from "./messages";

// The whole agenda is one chat message; a day with more events than this is cut, with a line saying so.
export const MAX_AGENDA_EVENTS = 50;
export const MAX_AGENDA_TASKS = 20;

/** Reads a user's calendar for the morning agenda; `GoogleCalendarAgenda` is one. */
export type AgendaCalendar = Pick<GoogleCalendarAgenda, "listEvents">;

/** Reads a user's to-dos for the morning agenda. */
export interface AgendaTasks {
	/**
	 * Returns `user`'s open to-dos due on or before `day` (`YYYY-MM-DD`), or `null` when they have not linked
	 * Google Tasks.
	 */
	dueTasks(user: ChatUser, day: string): Promise<TaskItem[] | null>;
}

/**
 * Writes the morning agenda posted to `user` for the day of `now` in `timeZone`: their primary calendar's events that day,
 * all-day ones first and then by start time, each timed one with its Meet link and marked when it overlaps another,
 * followed by their open to-dos due that day or earlier when `tasks` is given. Events they declined are left out.
 *
 * @param input `to` is the mention the post starts with; `calendar` absent counts as a calendar that cannot be read.
 * @returns The markdown to post: the agenda, 「今日の予定はありません」 when the day has no events (with the to-dos
 *   when there are any), the guidance to link Google when `user` has no link that reads the calendar, or a note
 *   that the calendar could not be read when Google fails.
 * @throws What `calendar.listEvents` throws other than `GoogleCalendarAgendaError`, which is a bug rather than an
 *   outage. A failure of `tasks` only leaves the to-dos out.
 * @feature reminder
 */
export async function agendaMarkdown(input: AgendaInput): Promise<string> {
	return (await readAgenda(input)).markdown;
}

/** What {@link agendaMarkdown} and {@link readAgenda} read the agenda with. */
export interface AgendaInput {
	user: ChatUser;
	to: string;
	now: number;
	timeZone: TimeZone;
	locale: Locale;
	calendar?: AgendaCalendar;
	tasks?: AgendaTasks;
}

/**
 * Writes the morning agenda as {@link agendaMarkdown} does, and returns with it the events it lists, for the prep of
 * the day's meetings offered beside it.
 *
 * @returns `markdown` as {@link agendaMarkdown} returns it; `events`, those it lists in its order, none when the
 *   calendar could not be read or has no link.
 * @throws As {@link agendaMarkdown}.
 */
export async function readAgenda(
	input: AgendaInput,
): Promise<{ markdown: string; events: AgendaEvent[] }> {
	const words = noticeWords(input.locale);
	const { user, to, timeZone } = input;
	if (input.calendar === undefined) {
		console.error(
			`the morning agenda of ${user.platform}:${user.userId} has no calendar to read`,
		);
		return { markdown: words.agendaFailed(to), events: [] };
	}
	const from = dayStart(input.now, timeZone);
	const until = addDays(input.now, 1, timeZone);
	let agenda: Awaited<ReturnType<AgendaCalendar["listEvents"]>>;
	try {
		agenda = await input.calendar.listEvents(
			user,
			{ from, to: until },
			MAX_AGENDA_EVENTS,
		);
	} catch (error) {
		if (!(error instanceof GoogleCalendarAgendaError)) {
			throw error;
		}
		console.error(
			`could not read the calendar of ${user.platform}:${user.userId} for the morning agenda`,
			error,
		);
		return { markdown: words.agendaFailed(to), events: [] };
	}
	if (agenda === null) {
		return { markdown: words.agendaNotLinked(to), events: [] };
	}
	const events = sortEvents(
		agenda.events.filter((event) => event.myResponse !== "declined"),
	);
	const overlapping = overlappingEvents(events);
	const lines =
		events.length === 0
			? [words.agendaNone(to)]
			: [
					words.agendaHeading(to, dateLabel(input.now, input.locale, timeZone)),
					...events.map((event) =>
						words.agendaEvent(
							event.allDay || (event.start <= from && event.end >= until)
								? words.agendaAllDay
								: timeRange(event.start, event.end, from, until, timeZone),
							event.title.trim() === "" ? words.agendaUntitled : event.title,
							event.meetLink ?? null,
							overlapping.has(event),
						),
					),
					...(agenda.truncated ? [words.agendaMore] : []),
				];
	const due = await dueTasks(input.tasks, user, formatDay(from, timeZone));
	if (due.length > 0) {
		lines.push(
			"",
			words.agendaTasks,
			...due.map((task) =>
				words.agendaTask(task.title, monthDay(task.due ?? "")),
			),
		);
	}
	return { markdown: lines.join("\n"), events };
}

/** All-day events first, by their first day; then timed ones by start, and by end among those starting together. */
function sortEvents(events: readonly AgendaEvent[]): AgendaEvent[] {
	return [...events].sort((a, b) => {
		if (a.allDay && b.allDay) {
			return a.startDate.localeCompare(b.startDate);
		}
		if (a.allDay) {
			return -1;
		}
		if (b.allDay) {
			return 1;
		}
		return a.start - b.start || a.end - b.end;
	});
}

/** Returns the timed events whose time overlaps another timed event's; all-day ones are never counted. */
function overlappingEvents(events: readonly AgendaEvent[]): Set<AgendaEvent> {
	const timed = events.flatMap((event) => (event.allDay ? [] : [event]));
	const found = new Set<AgendaEvent>();
	for (const [index, event] of timed.entries()) {
		for (const other of timed.slice(index + 1)) {
			if (event.start < other.end && other.start < event.end) {
				found.add(event);
				found.add(other);
			}
		}
	}
	return found;
}

/** Writes `start`–`end` as clock times of `zone`, leaving out a side that falls outside the day. */
function timeRange(
	start: number,
	end: number,
	dayStart: number,
	dayEnd: number,
	zone: TimeZone,
): string {
	const from = start < dayStart ? "" : formatClock(start, zone);
	const to = end > dayEnd ? "" : formatClock(end, zone);
	return start === end ? from : `${from}–${to}`;
}

/** Writes `YYYY-MM-DD` as `M/D`, as short in either language. */
function monthDay(day: string): string {
	const [, month, date] = day.split("-");
	return month === undefined || date === undefined
		? day
		: `${Number(month)}/${Number(date)}`;
}

/** Reads the open to-dos due on or before `day`, the earliest due first; none when they cannot be read. */
async function dueTasks(
	tasks: AgendaTasks | undefined,
	user: ChatUser,
	day: string,
): Promise<TaskItem[]> {
	if (tasks === undefined) {
		return [];
	}
	let read: TaskItem[] | null;
	try {
		read = await tasks.dueTasks(user, day);
	} catch (error) {
		console.warn(
			`could not read the to-dos of ${user.platform}:${user.userId} for the morning agenda`,
			error,
		);
		return [];
	}
	// Filtered again so that the agenda holds to what it says whatever the reader returns.
	return (read ?? [])
		.filter(
			(task) => !task.completed && task.due !== undefined && task.due <= day,
		)
		.sort(
			(a, b) =>
				(a.due ?? "").localeCompare(b.due ?? "") ||
				a.title.localeCompare(b.title),
		)
		.slice(0, MAX_AGENDA_TASKS);
}
