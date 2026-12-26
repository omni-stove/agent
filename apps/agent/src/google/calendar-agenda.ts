import type { ChatUser, Env } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import type { CalendarLinks } from "./calendar";
import { calendarEventsUrl, PRIMARY_CALENDAR_ID } from "./calendar-events";
import {
	type CalendarAccessRole,
	fetchShownCalendars,
	grantsCalendarList,
	isCalendarAccessRole,
	type ListedCalendar,
} from "./calendar-list";
import {
	type GoogleCredentialsDeps,
	googleCredentialsFor,
} from "./credentials";

// Google accepts any of these for events.list. calendar.events is the one the link asks for (`GOOGLE_SCOPES`); the
// others are kept so that a user who granted a broader or read-only one does not have to link again.
const AGENDA_SCOPES = new Set([
	"https://www.googleapis.com/auth/calendar.events",
	"https://www.googleapis.com/auth/calendar.events.readonly",
	"https://www.googleapis.com/auth/calendar.readonly",
	"https://www.googleapis.com/auth/calendar",
]);

// One more than the caller wants is asked for, to tell whether the list was cut; this bounds each page all the same.
const MAX_PAGE_SIZE = 250;
// Bounds the calls one calendar's read makes, whatever `limit` is given.
const MAX_PAGES = 10;
// The calendars are read at once, each with up to MAX_PAGES calls; this keeps one read within a Worker's
// subrequest limit however many calendars the user shows.
export const MAX_CALENDARS = 20;

/** A user's answer to an invitation, as Calendar's `attendees[].responseStatus` gives it. */
export type AttendeeResponse =
	| "accepted"
	| "declined"
	| "tentative"
	| "needsAction";

const RESPONSES: ReadonlySet<unknown> = new Set<AttendeeResponse>([
	"accepted",
	"declined",
	"tentative",
	"needsAction",
]);

function isAttendeeResponse(value: unknown): value is AttendeeResponse {
	return RESPONSES.has(value);
}

/** A calendar {@link GoogleCalendarAgenda.listEvents} reads. */
export interface AgendaCalendar {
	/** Calendar's id of the calendar; {@link PRIMARY_CALENDAR_ID} for the account's own one. */
	id: string;
	/** The name the user sees in Google Calendar. */
	name: string;
	/** What the user may do with the calendar. */
	accessRole: CalendarAccessRole;
}

/** What an event has besides its times, as {@link GoogleCalendarAgenda} reads it. */
interface AgendaEventBase {
	/** Calendar's event id; one per occurrence of a recurring event. */
	id: string;
	/**
	 * The id of the recurring event the occurrence is of, which {@link GoogleCalendarAgenda.listOccurrences} takes;
	 * absent for an event that does not repeat.
	 */
	recurringEventId?: string;
	/** The id of the calendar the event was read from, which, with `id`, names it to change it. */
	calendarId: string;
	/** The name of that calendar, as {@link AgendaCalendar.name}. */
	calendarName: string;
	/** What the user may do with that calendar. */
	calendarAccessRole: CalendarAccessRole;
	/** The event's title (`summary`); empty when it has none. */
	title: string;
	/** Whether the user is the event's organizer, who alone may change it for everyone. */
	organizerSelf: boolean;
	/**
	 * The user's answer to the event's invitation; absent when the event is not an invitation to them (they organize
	 * it, or are not among its attendees).
	 */
	myResponse?: AttendeeResponse;
	/** The number of the event's guests as Google lists them, the user among them; 0 for an event without guests. */
	attendeeCount: number;
	location?: string;
	/** The Google Meet link, when the event has one. */
	meetLink?: string;
	/** The event's page in Google Calendar. */
	htmlLink?: string;
	/**
	 * The files attached to the event (Meet adds the Gemini notes and the transcript here after a meeting), in
	 * Google's order; absent when it has none.
	 */
	attachments?: AgendaAttachment[];
}

/** A file attached to an event, as {@link GoogleCalendarAgenda} reads it. */
export interface AgendaAttachment {
	/** The file's title; its URL when Google gives none. */
	title: string;
	/** The file's page in Google Docs or Drive. */
	url: string;
}

/**
 * An event, as {@link GoogleCalendarAgenda.listEvents} returns it.
 *
 * - A timed event has `start` and `end` in Unix epoch milliseconds.
 * - An all-day event has `startDate` and `endDate` as `YYYY-MM-DD` days of the calendar's time zone, `endDate`
 *   exclusive (the day after the last), as Google gives them.
 */
export type AgendaEvent = AgendaEventBase &
	(
		| { allDay: false; start: number; end: number }
		| { allDay: true; startDate: string; endDate: string }
	);

/** What {@link GoogleCalendarAgenda.listEvents} returns. */
export interface Agenda {
	/** In ascending order of start, the calendars' events mixed. */
	events: AgendaEvent[];
	/** `true` when the calendars have more events in the range than were returned. */
	truncated: boolean;
	/**
	 * Every calendar that could be read, the primary one first, whether or not the `calendar` asked for matched it;
	 * with `primaryOnly`, the primary calendar alone.
	 */
	calendars: AgendaCalendar[];
	/**
	 * `true` when only the primary calendar was read because the link lacks a scope that reads the calendar list
	 * (`CALENDAR_LIST_SCOPE`); linking Google again with it reads the other calendars too.
	 */
	primaryOnly: boolean;
}

/** Raised when the events could not be read for a reason other than a missing link or scope. */
export class GoogleCalendarAgendaError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "GoogleCalendarAgendaError";
	}
}

/** The start or end of an event in `events.list`'s answer. */
interface EventTime {
	date?: string;
	dateTime?: string;
}

/** `events.list`'s answer, as far as it is read here. */
interface EventsListResponse {
	/** The calendar's title. */
	summary?: string;
	/** The user's access role on the calendar. */
	accessRole?: string;
	/** The calendar's time zone, in which an all-day event's days are. */
	timeZone?: string;
	items?: {
		id?: string;
		recurringEventId?: string;
		status?: string;
		summary?: string;
		location?: string;
		htmlLink?: string;
		hangoutLink?: string;
		conferenceData?: {
			entryPoints?: { entryPointType?: string; uri?: string }[];
		};
		start?: EventTime;
		end?: EventTime;
		organizer?: { self?: boolean };
		attendees?: { self?: boolean; responseStatus?: string }[];
		attachments?: {
			fileUrl?: string;
			fileId?: string;
			title?: string;
			mimeType?: string;
		}[];
	}[];
	nextPageToken?: string;
}

/** An event with the instant it starts, by which the calendars' events are mixed. */
interface Keyed {
	event: AgendaEvent;
	key: number;
}

/** One calendar's events, in Google's order. */
interface CalendarRead {
	calendar: AgendaCalendar;
	events: Keyed[];
	truncated: boolean;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Reads the events of the calendars of the Google account a user linked, with Calendar's `events.list`
 * (recurring events expanded into their occurrences, ordered by start): every calendar they show in Google Calendar
 * when the link may read the calendar list, else the primary one alone. It reads only the user's own calendars;
 * other people's availability is `GoogleCalendar`'s.
 *
 * Needs a scope that reads events (the `calendar.events` the link asks for, or a broader or read-only Calendar
 * scope) and the Calendar API enabled on the Google Cloud project; `CALENDAR_LIST_SCOPE` besides to read the
 * calendars other than the primary one.
 */
export class GoogleCalendarAgenda {
	readonly #links: CalendarLinks;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Calendar API. */
	constructor(deps: { links: CalendarLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns the events of `user`'s calendars that overlap `[from, to)`, cancelled ones left out.
	 *
	 * When the link may read the calendar list, every calendar the user shows in Google Calendar is read but those of
	 * which they see only free/busy, at most {@link MAX_CALENDARS} of them (the primary one first; `truncated` when
	 * more were left out). Otherwise the primary calendar alone is read, and the result says `primaryOnly`.
	 *
	 * @param range Unix epoch milliseconds, `from` < `to`.
	 * @param limit The most events to return, at least 1.
	 * @param options `calendar` reads only the calendars whose name contains it, as {@link calendarNameMatches}
	 *   tells.
	 * @returns `null` when `user` has not linked a Google account, or the link lacks a scope that reads events
	 *   (also when Google says so though the stored scopes include one, e.g. after the user revoked it).
	 * @throws {RangeError} When the range is not finite times with `from` before `to`, or `limit` is not a
	 *   positive integer.
	 * @throws {GoogleCalendarAgendaError} When the link or its access token cannot be read, the Calendar API
	 *   cannot be reached, refuses for another reason, or answers something that cannot be read; the original
	 *   error, if any, is its `cause`.
	 */
	async listEvents(
		user: ChatUser,
		range: { from: number; to: number },
		limit: number,
		options: { calendar?: string } = {},
	): Promise<Agenda | null> {
		if (
			!Number.isFinite(range.from) ||
			!Number.isFinite(range.to) ||
			range.from >= range.to
		) {
			throw new RangeError(
				`not a range of events: ${range.from} – ${range.to}`,
			);
		}
		if (!Number.isInteger(limit) || limit < 1) {
			throw new RangeError(`not a number of events: ${limit}`);
		}
		const query = options.calendar;
		const wanted = (calendar: AgendaCalendar) =>
			query === undefined || calendarNameMatches(calendar.name, query);
		const link = await this.#link(user);
		if (link === null) {
			return null;
		}
		const shown = link.listsCalendars
			? await this.#shownCalendars(link.token)
			: null;
		if (shown === null) {
			const read = await this.#readCalendar(link.token, null, range, limit);
			if (read === null || read === "missing") {
				return null;
			}
			const reads = wanted(read.calendar) ? [read] : [];
			return {
				...mix(reads, limit),
				calendars: [read.calendar],
				primaryOnly: true,
			};
		}
		const calendars = shown
			.filter((calendar) => calendar.accessRole !== "freeBusyReader")
			.map(agendaCalendar);
		const targets = calendars.filter(wanted);
		const answers = await Promise.all(
			targets
				.slice(0, MAX_CALENDARS)
				.map((calendar) =>
					this.#readCalendar(link.token, calendar, range, limit),
				),
		);
		const reads: CalendarRead[] = [];
		for (const answer of answers) {
			if (answer === null) {
				return null;
			}
			if (answer !== "missing") {
				reads.push(answer);
			}
		}
		const mixed = mix(reads, limit);
		return {
			events: mixed.events,
			truncated: mixed.truncated || targets.length > MAX_CALENDARS,
			calendars,
			primaryOnly: false,
		};
	}

	/**
	 * Returns the occurrences of one recurring event that overlap `[from, to)`, with Calendar's `events.instances`,
	 * cancelled ones left out, in ascending order of start. Only that event's occurrences are read, so another
	 * meeting that merely has a similar title is never among them.
	 *
	 * @param series The calendar the event is on (as an {@link AgendaEvent} of {@link listEvents} names it, whose
	 *   name and access role the occurrences are given) and the id of the recurring event.
	 * @param range Unix epoch milliseconds, `from` < `to`.
	 * @param limit The most occurrences to return, at least 1; the latest ones are kept.
	 * @returns `null` when `user` has not linked a Google account, or the link lacks a scope that reads events;
	 *   `"missing"` when the calendar or the recurring event is gone or no longer shared with the user.
	 * @throws {RangeError} When the range is not finite times with `from` before `to`, `limit` is not a positive
	 *   integer, or an id is empty.
	 * @throws {GoogleCalendarAgendaError} As for {@link listEvents}.
	 */
	async listOccurrences(
		user: ChatUser,
		series: {
			calendarId: string;
			calendarName: string;
			calendarAccessRole: CalendarAccessRole;
			recurringEventId: string;
		},
		range: { from: number; to: number },
		limit: number,
	): Promise<
		{ events: AgendaEvent[]; truncated: boolean } | "missing" | null
	> {
		if (
			!Number.isFinite(range.from) ||
			!Number.isFinite(range.to) ||
			range.from >= range.to
		) {
			throw new RangeError(
				`not a range of occurrences: ${range.from} – ${range.to}`,
			);
		}
		if (!Number.isInteger(limit) || limit < 1) {
			throw new RangeError(`not a number of occurrences: ${limit}`);
		}
		if (series.recurringEventId === "") {
			throw new RangeError("the recurring event id is empty");
		}
		const base = calendarEventsUrl(series.calendarId);
		const link = await this.#link(user);
		if (link === null) {
			return null;
		}
		const calendar: AgendaCalendar = {
			id: series.calendarId,
			name: series.calendarName,
			accessRole: series.calendarAccessRole,
		};
		const read: Keyed[] = [];
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const url = new URL(
				`${base}/${encodeURIComponent(series.recurringEventId)}/instances`,
			);
			url.searchParams.set("timeMin", new Date(range.from).toISOString());
			url.searchParams.set("timeMax", new Date(range.to).toISOString());
			url.searchParams.set("maxResults", String(MAX_PAGE_SIZE));
			if (pageToken !== undefined) {
				url.searchParams.set("pageToken", pageToken);
			}
			const answer = await this.#get(
				link.token,
				"events.instances",
				url.toString(),
			);
			if (answer === "insufficientScope") {
				return null;
			}
			if (answer === "forbiddenOrMissing") {
				return "missing";
			}
			for (const item of answer.items ?? []) {
				const event = readEvent(item, calendar, answer.timeZone);
				if (event !== null) {
					read.push(event);
				}
			}
			pageToken = answer.nextPageToken || undefined;
			if (pageToken === undefined) {
				break;
			}
		}
		// Google documents no order for instances; a stable sort keeps its order among those that start together.
		const sorted = read
			.sort((a, b) => a.key - b.key)
			.map((each) => each.event);
		return {
			events: sorted.slice(-limit),
			truncated: sorted.length > limit || pageToken !== undefined,
		};
	}

	/**
	 * Returns `user`'s access token and whether the link may read the calendar list, or `null` when they have not
	 * linked or the link lacks the scope that reads events.
	 */
	async #link(
		user: ChatUser,
	): Promise<{ token: string; listsCalendars: boolean } | null> {
		try {
			const link = await this.#links.find(user);
			if (link === null || !grantsCalendarAgenda(link.scopes)) {
				return null;
			}
			// `null` also when the user unlinked between reading the link and refreshing its token.
			const token = await this.#links.accessToken(user);
			return token === null
				? null
				: { token, listsCalendars: grantsCalendarList(link.scopes) };
		} catch (error) {
			throw new GoogleCalendarAgendaError(
				`the Google link of ${user.platform}:${user.userId} cannot be used`,
				{ cause: error },
			);
		}
	}

	/** Returns the calendars the user shows, or `null` when Google says the token may not read the list. */
	async #shownCalendars(token: string): Promise<ListedCalendar[] | null> {
		try {
			return await fetchShownCalendars(this.#fetch, token);
		} catch (error) {
			throw new GoogleCalendarAgendaError(
				"the calendars shown in Google Calendar could not be read",
				{ cause: error },
			);
		}
	}

	/**
	 * Reads the events of `calendar` (the primary one when `null`, whose name and access role are then taken from
	 * `events.list`'s answer) in Google's order, up to one more than `limit`.
	 *
	 * @returns `null` when Google says the token lacks the scope, `"missing"` when a calendar other than the primary
	 *   one is gone or no longer shared with the user.
	 */
	async #readCalendar(
		token: string,
		calendar: AgendaCalendar | null,
		range: { from: number; to: number },
		limit: number,
	): Promise<CalendarRead | "missing" | null> {
		const id = calendar?.id ?? PRIMARY_CALENDAR_ID;
		const events: Keyed[] = [];
		let read = calendar;
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const answer = await this.#page(token, id, range, {
				size: Math.min(MAX_PAGE_SIZE, limit - events.length + 1),
				pageToken,
			});
			if (answer === "insufficientScope") {
				return null;
			}
			if (answer === "forbiddenOrMissing") {
				if (id === PRIMARY_CALENDAR_ID) {
					throw new GoogleCalendarAgendaError(
						"Google Calendar API events.list could not find the primary calendar",
					);
				}
				return "missing";
			}
			read ??= {
				id,
				name: nonBlank(answer.summary) ?? id,
				// The primary calendar is the user's own; Google answers `owner` for it.
				accessRole: isCalendarAccessRole(answer.accessRole)
					? answer.accessRole
					: "owner",
			};
			for (const item of answer.items ?? []) {
				const event = readEvent(item, read, answer.timeZone);
				if (event !== null) {
					events.push(event);
				}
			}
			pageToken = answer.nextPageToken || undefined;
			if (pageToken === undefined || events.length > limit) {
				break;
			}
		}
		if (read === null) {
			throw new GoogleCalendarAgendaError(
				"Google Calendar API events.list was not called",
			);
		}
		return {
			calendar: read,
			events,
			truncated: events.length > limit || pageToken !== undefined,
		};
	}

	/**
	 * Reads one page of `events.list` of the calendar `calendarId`, or how Google refused it when the token lacks
	 * the scope or the calendar cannot be reached.
	 */
	async #page(
		token: string,
		calendarId: string,
		range: { from: number; to: number },
		options: { size: number; pageToken: string | undefined },
	): Promise<EventsListResponse | "insufficientScope" | "forbiddenOrMissing"> {
		const url = new URL(calendarEventsUrl(calendarId));
		url.searchParams.set("timeMin", new Date(range.from).toISOString());
		url.searchParams.set("timeMax", new Date(range.to).toISOString());
		url.searchParams.set("singleEvents", "true");
		url.searchParams.set("orderBy", "startTime");
		url.searchParams.set("maxResults", String(options.size));
		if (options.pageToken !== undefined) {
			url.searchParams.set("pageToken", options.pageToken);
		}
		return this.#get(token, "events.list", url.toString());
	}

	/**
	 * Calls `method` (`events.list` or `events.instances`, which answer alike) at `url`, and returns its answer, or
	 * how Google refused it when the token lacks the scope or the calendar or event cannot be reached.
	 */
	async #get(
		token: string,
		method: string,
		url: string,
	): Promise<EventsListResponse | "insufficientScope" | "forbiddenOrMissing"> {
		let response: Response;
		try {
			response = await this.#fetch(url, {
				headers: { Authorization: `Bearer ${token}` },
			});
		} catch (error) {
			throw new GoogleCalendarAgendaError(
				`Google Calendar API ${method} could not be called`,
				{ cause: error },
			);
		}
		if (!response.ok) {
			const reason = await errorReason(response);
			const failure = classifyGoogleFailure(response.status, reason);
			if (failure === "insufficientScope" || failure === "forbiddenOrMissing") {
				return failure;
			}
			throw new GoogleCalendarAgendaError(
				`Google Calendar API ${method} failed: ${response.status} ${reason ?? failure}`,
			);
		}
		let body: EventsListResponse | null;
		try {
			body = (await response.json()) as EventsListResponse | null;
		} catch (error) {
			throw new GoogleCalendarAgendaError(
				`Google Calendar API ${method} answered without JSON`,
				{ cause: error },
			);
		}
		if (
			body === null ||
			typeof body !== "object" ||
			(body.items !== undefined && !Array.isArray(body.items))
		) {
			throw new GoogleCalendarAgendaError(
				`Google Calendar API ${method} answered without a list of events`,
			);
		}
		return body;
	}
}

/**
 * Whether the calendar named `name` is the one a user means by `query`: its name contains it, regardless of case
 * and of full- and half-width forms. A blank `query` matches every calendar.
 */
export function calendarNameMatches(name: string, query: string): boolean {
	return fold(name).includes(fold(query));
}

function fold(text: string): string {
	return text.normalize("NFKC").trim().toLowerCase();
}

function nonBlank(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** Names the primary calendar by {@link PRIMARY_CALENDAR_ID}, as the tools that change events default to it. */
function agendaCalendar(calendar: ListedCalendar): AgendaCalendar {
	return {
		id: calendar.primary ? PRIMARY_CALENDAR_ID : calendar.id,
		name: calendar.name,
		accessRole: calendar.accessRole,
	};
}

/**
 * Mixes the calendars' events by start, each calendar's kept in Google's order and an earlier calendar's first
 * among those that start together, and keeps the first `limit`.
 */
function mix(
	reads: readonly CalendarRead[],
	limit: number,
): { events: AgendaEvent[]; truncated: boolean } {
	const heads = reads.map(() => 0);
	const events: AgendaEvent[] = [];
	for (;;) {
		let next = -1;
		for (const [index, read] of reads.entries()) {
			const head = read.events[heads[index]];
			if (
				head !== undefined &&
				(next === -1 || head.key < reads[next].events[heads[next]].key)
			) {
				next = index;
			}
		}
		if (next === -1) {
			break;
		}
		events.push(reads[next].events[heads[next]].event);
		heads[next] += 1;
	}
	return {
		events: events.slice(0, limit),
		truncated: events.length > limit || reads.some((read) => read.truncated),
	};
}

/**
 * Returns the instant `date` (`YYYY-MM-DD`) begins in `timeZone`, by which an all-day event is put among timed
 * ones; midnight UTC when the time zone is absent or not one the runtime knows.
 */
function dayStart(date: string, timeZone: string | undefined): number {
	const utc = Date.parse(`${date}T00:00:00Z`);
	if (timeZone === undefined) {
		return utc;
	}
	let parts: Intl.DateTimeFormatPart[];
	try {
		parts = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		}).formatToParts(utc);
	} catch {
		return utc;
	}
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		Number(parts.find((each) => each.type === type)?.value);
	const local = Date.UTC(
		part("year"),
		part("month") - 1,
		part("day"),
		part("hour"),
		part("minute"),
		part("second"),
	);
	const offset = local - utc;
	return Number.isFinite(offset) ? utc - offset : utc;
}

/**
 * Reads one item of `events.list` of `calendar`, whose time zone is `timeZone`.
 *
 * @returns `null` for a cancelled occurrence, or an item without an id or readable times.
 */
function readEvent(
	item: NonNullable<EventsListResponse["items"]>[number],
	calendar: AgendaCalendar,
	timeZone: string | undefined,
): Keyed | null {
	if (
		typeof item?.id !== "string" ||
		item.id === "" ||
		item.status === "cancelled"
	) {
		return null;
	}
	const organizerSelf = item.organizer?.self === true;
	const attendees = Array.isArray(item.attendees) ? item.attendees : [];
	const base: AgendaEventBase = {
		id: item.id,
		calendarId: calendar.id,
		calendarName: calendar.name,
		calendarAccessRole: calendar.accessRole,
		title: typeof item.summary === "string" ? item.summary : "",
		organizerSelf,
		attendeeCount: attendees.length,
	};
	const recurringEventId = nonBlank(item.recurringEventId);
	if (recurringEventId !== undefined) {
		base.recurringEventId = recurringEventId;
	}
	const me =attendees.find((attendee) => attendee?.self === true);
	const response = me?.responseStatus;
	if (!organizerSelf && isAttendeeResponse(response)) {
		base.myResponse = response;
	}
	if (typeof item.location === "string" && item.location !== "") {
		base.location = item.location;
	}
	const meetLink =
		item.hangoutLink ||
		item.conferenceData?.entryPoints?.find(
			(entry) => entry.entryPointType === "video",
		)?.uri;
	if (typeof meetLink === "string" && meetLink !== "") {
		base.meetLink = meetLink;
	}
	if (typeof item.htmlLink === "string" && item.htmlLink !== "") {
		base.htmlLink = item.htmlLink;
	}
	const attachments = (
		Array.isArray(item.attachments) ? item.attachments : []
	).flatMap((attachment) => {
		const read = readAttachment(attachment);
		return read === null ? [] : [read];
	});
	if (attachments.length > 0) {
		base.attachments = attachments;
	}
	const startDate = item.start?.date;
	const endDate = item.end?.date;
	if (typeof startDate === "string" && typeof endDate === "string") {
		if (!DATE.test(startDate) || !DATE.test(endDate) || startDate >= endDate) {
			return null;
		}
		return {
			event: { ...base, allDay: true, startDate, endDate },
			key: dayStart(startDate, timeZone),
		};
	}
	const start = Date.parse(item.start?.dateTime ?? "");
	const end = Date.parse(item.end?.dateTime ?? "");
	if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
		return null;
	}
	return { event: { ...base, allDay: false, start, end }, key: start };
}

const GOOGLE_DOCUMENT_MIME_TYPE = "application/vnd.google-apps.document";

/**
 * Reads one of an event's `attachments`: its `fileUrl`, or, when Google gives only the Drive `fileId`, the page of
 * that file (in Google Docs for a document, in Drive otherwise).
 *
 * @returns `null` when it has neither an `https` `fileUrl` nor a `fileId`.
 */
function readAttachment(
	attachment: NonNullable<
		NonNullable<EventsListResponse["items"]>[number]["attachments"]
	>[number],
): AgendaAttachment | null {
	if (attachment === null || typeof attachment !== "object") {
		return null;
	}
	const url = httpsUrl(attachment.fileUrl) ?? driveFileUrl(attachment);
	if (url === undefined) {
		return null;
	}
	return { title: nonBlank(attachment.title)?.trim() ?? url, url };
}

// A link the model is shown and may pass on to the reading tools; another scheme is not a file's page.
function httpsUrl(value: unknown): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	try {
		return new URL(value).protocol === "https:" ? value : undefined;
	} catch {
		return undefined;
	}
}

function driveFileUrl(attachment: {
	fileId?: unknown;
	mimeType?: unknown;
}): string | undefined {
	const id = nonBlank(attachment.fileId);
	if (id === undefined) {
		return undefined;
	}
	const encoded = encodeURIComponent(id);
	return attachment.mimeType === GOOGLE_DOCUMENT_MIME_TYPE
		? `https://docs.google.com/document/d/${encoded}/edit`
		: `https://drive.google.com/file/d/${encoded}/view`;
}

/**
 * Returns the {@link GoogleCalendarAgenda} over the users' links in D1 (`D1GoogleCredentials`), built on the
 * first call. While the Worker's Google secrets are not all set no one can have linked, so every call is `null`.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Calendar API.
 */
export function googleCalendarAgendaFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): GoogleCalendarAgenda {
	let credentials: ReturnType<typeof googleCredentialsFor> | undefined;
	// Built lazily so that a malformed GOOGLE_TOKEN_KEY fails only the call, as a GoogleCalendarAgendaError.
	const built = () => {
		credentials ??= googleCredentialsFor(env, deps);
		return credentials;
	};
	return new GoogleCalendarAgenda({
		links: {
			async find(user) {
				const links = await built();
				return links === null ? null : links.find(user);
			},
			async accessToken(user) {
				const links = await built();
				return links === null ? null : links.accessToken(user);
			},
		},
		fetch: deps.fetch,
	});
}

/** Whether the space-separated `scopes` of a Google link include one that reads calendar events. */
export function grantsCalendarAgenda(scopes: string): boolean {
	return scopes.split(/\s+/).some((scope) => AGENDA_SCOPES.has(scope));
}
