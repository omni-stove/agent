import type { ChatUser, Env } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import type { CalendarLinks } from "./calendar";
import { calendarEventsUrl, PRIMARY_CALENDAR_ID } from "./calendar-events";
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
// Bounds the calls one read makes, whatever `limit` is given.
const MAX_PAGES = 10;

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

/** What an event of the primary calendar has besides its times, as {@link GoogleCalendarAgenda} reads it. */
interface AgendaEventBase {
	/** Calendar's event id; one per occurrence of a recurring event. */
	id: string;
	/** The id of the calendar the event was read from, which, with `id`, names it to change it. */
	calendarId: string;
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
}

/**
 * An event of the primary calendar, as {@link GoogleCalendarAgenda.listEvents} returns it.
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
	/** In ascending order of start, as Google orders them. */
	events: AgendaEvent[];
	/** `true` when the calendar has more events in the range than were returned. */
	truncated: boolean;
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
	items?: {
		id?: string;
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
	}[];
	nextPageToken?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Reads the events of the primary calendar of the Google account a user linked, with Calendar's `events.list`
 * (recurring events expanded into their occurrences, ordered by start). It reads only the user's own calendar;
 * other people's availability is `GoogleCalendar`'s.
 *
 * Needs a scope that reads events (the `calendar.events` the link asks for, or a broader or read-only Calendar
 * scope) and the Calendar API enabled on the Google Cloud project.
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
	 * Returns the events of `user`'s primary calendar that overlap `[from, to)`, cancelled ones left out.
	 *
	 * @param range Unix epoch milliseconds, `from` < `to`.
	 * @param limit The most events to return, at least 1.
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
		const token = await this.#token(user);
		if (token === null) {
			return null;
		}
		const events: AgendaEvent[] = [];
		let pageToken: string | undefined;
		for (let page = 0; page < MAX_PAGES; page++) {
			const answer = await this.#page(token, range, {
				size: Math.min(MAX_PAGE_SIZE, limit - events.length + 1),
				pageToken,
			});
			if (answer === null) {
				return null;
			}
			for (const item of answer.items ?? []) {
				const event = readEvent(item);
				if (event !== null) {
					events.push(event);
				}
			}
			pageToken = answer.nextPageToken || undefined;
			if (pageToken === undefined || events.length > limit) {
				break;
			}
		}
		return {
			events: events.slice(0, limit),
			truncated: events.length > limit || pageToken !== undefined,
		};
	}

	/** Returns `user`'s access token, or `null` when they have not linked or the link lacks the scope. */
	async #token(user: ChatUser): Promise<string | null> {
		try {
			const link = await this.#links.find(user);
			if (link === null || !grantsCalendarAgenda(link.scopes)) {
				return null;
			}
			// `null` also when the user unlinked between reading the link and refreshing its token.
			return await this.#links.accessToken(user);
		} catch (error) {
			throw new GoogleCalendarAgendaError(
				`the Google link of ${user.platform}:${user.userId} cannot be used`,
				{ cause: error },
			);
		}
	}

	/** Reads one page of `events.list`, or `null` when Google says the token lacks the scope. */
	async #page(
		token: string,
		range: { from: number; to: number },
		options: { size: number; pageToken: string | undefined },
	): Promise<EventsListResponse | null> {
		const url = new URL(calendarEventsUrl(PRIMARY_CALENDAR_ID));
		url.searchParams.set("timeMin", new Date(range.from).toISOString());
		url.searchParams.set("timeMax", new Date(range.to).toISOString());
		url.searchParams.set("singleEvents", "true");
		url.searchParams.set("orderBy", "startTime");
		url.searchParams.set("maxResults", String(options.size));
		if (options.pageToken !== undefined) {
			url.searchParams.set("pageToken", options.pageToken);
		}
		let response: Response;
		try {
			response = await this.#fetch(url.toString(), {
				headers: { Authorization: `Bearer ${token}` },
			});
		} catch (error) {
			throw new GoogleCalendarAgendaError(
				"Google Calendar API events.list could not be called",
				{ cause: error },
			);
		}
		if (!response.ok) {
			const reason = await errorReason(response);
			const failure = classifyGoogleFailure(response.status, reason);
			if (failure === "insufficientScope") {
				return null;
			}
			throw new GoogleCalendarAgendaError(
				`Google Calendar API events.list failed: ${response.status} ${reason ?? failure}`,
			);
		}
		let body: EventsListResponse | null;
		try {
			body = (await response.json()) as EventsListResponse | null;
		} catch (error) {
			throw new GoogleCalendarAgendaError(
				"Google Calendar API events.list answered without JSON",
				{ cause: error },
			);
		}
		if (
			body === null ||
			typeof body !== "object" ||
			(body.items !== undefined && !Array.isArray(body.items))
		) {
			throw new GoogleCalendarAgendaError(
				"Google Calendar API events.list answered without a list of events",
			);
		}
		return body;
	}
}

/**
 * Reads one item of `events.list`.
 *
 * @returns `null` for a cancelled occurrence, or an item without an id or readable times.
 */
function readEvent(
	item: NonNullable<EventsListResponse["items"]>[number],
): AgendaEvent | null {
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
		calendarId: PRIMARY_CALENDAR_ID,
		title: typeof item.summary === "string" ? item.summary : "",
		organizerSelf,
		attendeeCount: attendees.length,
	};
	const me = attendees.find((attendee) => attendee?.self === true);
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
	const startDate = item.start?.date;
	const endDate = item.end?.date;
	if (typeof startDate === "string" && typeof endDate === "string") {
		if (!DATE.test(startDate) || !DATE.test(endDate) || startDate >= endDate) {
			return null;
		}
		return { ...base, allDay: true, startDate, endDate };
	}
	const start = Date.parse(item.start?.dateTime ?? "");
	const end = Date.parse(item.end?.dateTime ?? "");
	if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
		return null;
	}
	return { ...base, allDay: false, start, end };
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
