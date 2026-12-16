import type { ChatUser, Env } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import type { CalendarLinks } from "./calendar";
import {
	type GoogleCredentialsDeps,
	googleCredentialsFor,
} from "./credentials";

/** The id that names a Google account's own calendar; the default of every `calendarId` here. */
export const PRIMARY_CALENDAR_ID = "primary";

const GOOGLE_CALENDARS_URL = "https://www.googleapis.com/calendar/v3/calendars";

/**
 * Returns the URL of Calendar's `events` collection of the calendar `calendarId`, under which an event is
 * `/{eventId}`.
 *
 * @throws {RangeError} When `calendarId` is empty.
 */
export function calendarEventsUrl(calendarId: string): string {
	if (calendarId === "") {
		throw new RangeError("the calendar id is empty");
	}
	return `${GOOGLE_CALENDARS_URL}/${encodeURIComponent(calendarId)}/events`;
}

/** Calendar's `events` collection of the linked account's primary calendar. */
export const GOOGLE_PRIMARY_EVENTS_URL = calendarEventsUrl(PRIMARY_CALENDAR_ID);

/** The narrowest OAuth scope that lets `events.insert`, `events.patch` and `events.delete` write the user's calendars. */
export const CALENDAR_EVENTS_SCOPE =
	"https://www.googleapis.com/auth/calendar.events";

// Google accepts either for events.insert/patch/delete; a user who granted the broader one does not have to link again.
const EVENTS_SCOPES = new Set([
	CALENDAR_EVENTS_SCOPE,
	"https://www.googleapis.com/auth/calendar",
]);

// events.get also accepts the read-only scopes, so a user who granted only those can still look an event up.
const READ_EVENTS_SCOPES = new Set([
	...EVENTS_SCOPES,
	"https://www.googleapis.com/auth/calendar.events.readonly",
	"https://www.googleapis.com/auth/calendar.readonly",
]);

/** The time of an event that starts and ends at given instants. */
export interface TimedEventSpan {
	/** Unix epoch milliseconds, `start` < `end`. */
	start: number;
	end: number;
	startDate?: never;
	endDate?: never;
}

/**
 * The time of an all-day event, in calendar dates (`YYYY-MM-DD`) that the calendar shows without a time zone.
 * As in Calendar, `endDate` is the day after the last day: a one-day event on 2026-12-05 is `2026-12-05` –
 * `2026-12-06`.
 */
export interface AllDayEventSpan {
	startDate: string;
	/** Exclusive; after `startDate`. */
	endDate: string;
	start?: never;
	end?: never;
}

/** The time of an event: either {@link TimedEventSpan} or {@link AllDayEventSpan}. */
export type CalendarEventSpan = TimedEventSpan | AllDayEventSpan;

/** An event to add to a calendar. */
export type NewCalendarEvent = CalendarEventSpan & {
	/** The event's title (`summary`). */
	title: string;
	location?: string;
	description?: string;
	/**
	 * The email addresses to invite. When there is any, Google sends them the invitation; when absent or empty,
	 * no one is invited and nothing is sent.
	 */
	attendees?: readonly string[];
	/**
	 * Whether Google is asked to attach a new Google Meet conference to the event. Off unless set, since an event
	 * such as a restaurant booking has no use for one.
	 */
	meet?: boolean;
	/**
	 * The id to create the event under, from {@link calendarEventIdFor}. With it, adding the same event again (after
	 * a failure that may have happened once Google had stored it) answers the event already there rather than
	 * adding a second one.
	 */
	id?: string;
};

/** An event added to a calendar. */
export interface AddedCalendarEvent {
	/** Calendar's event id, for {@link GoogleCalendarEvents.deleteEvent}. */
	id: string;
	/** The event's page in Google Calendar, when Google answers one. */
	htmlLink?: string;
	/**
	 * The Google Meet link of the conference asked for with {@link NewCalendarEvent.meet}; absent when none was
	 * asked for, or Google answered the event before the conference was created.
	 */
	meetUrl?: string;
}

/**
 * The changes to make to an event with {@link GoogleCalendarEvents.updateEvent}; a field left out is kept. A new
 * time is given whole: both `start` and `end`, or both `startDate` and `endDate` (which also turns a timed event
 * into an all-day one, and the other way round). An empty `location` or `description` clears it.
 */
export type CalendarEventPatch = (
	| CalendarEventSpan
	| {
			start?: never;
			end?: never;
			startDate?: never;
			endDate?: never;
	  }
) & {
	title?: string;
	location?: string;
	description?: string;
};

/** An attendee's answer to an invitation, as Calendar names it. */
export type AttendeeResponseStatus =
	| "needsAction"
	| "declined"
	| "tentative"
	| "accepted";

/** The answers {@link GoogleCalendarEvents.respondToEvent} can give. */
export type EventResponse = "accepted" | "declined" | "tentative";

/** An attendee of an event. */
export interface CalendarEventAttendee {
	/** Absent for an attendee Google does not show the address of. */
	email?: string;
	displayName?: string;
	responseStatus: AttendeeResponseStatus;
	/** Whether this attendee is the user the event was read for. */
	self: boolean;
	/** Whether this attendee organizes the event. */
	organizer: boolean;
	optional: boolean;
}

/** An event as {@link GoogleCalendarEvents.getEvent} reads it. */
export type CalendarEventDetail = (
	| ({ allDay: false } & TimedEventSpan)
	| ({ allDay: true } & AllDayEventSpan)
) & {
	id: string;
	/** Empty when the event has no title. */
	title: string;
	location?: string;
	description?: string;
	htmlLink?: string;
	/** Whether the user the event was read for organizes it, so that they can change everything about it. */
	organizerIsSelf: boolean;
	organizer?: { email?: string; displayName?: string };
	/** Empty for an event without guests. */
	attendees: CalendarEventAttendee[];
	/** The user's own answer to the invitation; `null` when they are not among the attendees. */
	selfResponse: AttendeeResponseStatus | null;
	/**
	 * The event's version (Calendar's `etag`), which changes whenever the event does; pass it as `ifMatch` to
	 * {@link GoogleCalendarEvents.updateEvent} or {@link GoogleCalendarEvents.deleteEvent} to act on this version
	 * alone. Absent when Google answered none.
	 */
	etag?: string;
};

/** Raised when an event could not be read or written for a reason other than a missing link or scope. */
export class GoogleCalendarEventsError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "GoogleCalendarEventsError";
	}
}

/** Raised when the event to read or change is not in the calendar (never was, or was deleted). */
export class GoogleCalendarEventNotFoundError extends GoogleCalendarEventsError {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "GoogleCalendarEventNotFoundError";
	}
}

/**
 * Raised by {@link GoogleCalendarEvents.updateEvent} and {@link GoogleCalendarEvents.deleteEvent} when the event is
 * no longer at the version given as `ifMatch`; nothing was written.
 */
export class GoogleCalendarEventChangedError extends GoogleCalendarEventsError {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "GoogleCalendarEventChangedError";
	}
}

/** Raised by {@link GoogleCalendarEvents.respondToEvent} when the user is not among the event's attendees. */
export class GoogleCalendarNotAttendeeError extends GoogleCalendarEventsError {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "GoogleCalendarNotAttendeeError";
	}
}

interface RawEventTime {
	date?: string;
	dateTime?: string;
	timeZone?: string;
}

interface RawAttendee {
	email?: string;
	displayName?: string;
	responseStatus?: string;
	self?: boolean;
	organizer?: boolean;
	optional?: boolean;
	[field: string]: unknown;
}

/** An event in the answer of `events.insert`, `events.get` or `events.patch`, as far as it is read here. */
interface RawEvent {
	id?: string;
	etag?: string;
	status?: string;
	htmlLink?: string;
	summary?: string;
	location?: string;
	description?: string;
	start?: RawEventTime;
	end?: RawEventTime;
	organizer?: { email?: string; displayName?: string; self?: boolean };
	attendees?: RawAttendee[];
	hangoutLink?: string;
	conferenceData?: {
		entryPoints?: { entryPointType?: string; uri?: string }[];
	};
}

type IdentifiedEvent = RawEvent & { id: string };

/** The outcome of reading an event: the event, `"gone"` when it is not in the calendar, `null` for a missing scope. */
type ReadEvent =
	| { event: IdentifiedEvent; etag: string | null }
	| "gone"
	| null;

// Google answers 412 when the event changed after it was read; a second read and write settles that unless the
// event keeps changing, which is then reported rather than retried forever.
const RESPOND_ATTEMPTS = 2;

/**
 * Reads, adds, changes and deletes events of a calendar (the primary one unless another is named) of the Google
 * account a user linked, and answers invitations, with Calendar's `events.get`, `events.insert`, `events.patch`
 * and `events.delete`. Updates go out to the other attendees whenever an event has any, so that a change, a
 * cancellation or an answer reaches them; an event without guests changes without any email.
 *
 * Needs {@link CALENDAR_EVENTS_SCOPE} (or the full Calendar scope) on the link to write, a read-only Calendar
 * scope at least to read, and the Calendar API enabled on the Google Cloud project.
 *
 * @feature calendar
 */
export class GoogleCalendarEvents {
	readonly #links: CalendarLinks;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Calendar API. */
	constructor(deps: { links: CalendarLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Reads the event `eventId` of `user`'s calendar `calendarId`.
	 *
	 * @param calendarId The calendar's id; defaults to {@link PRIMARY_CALENDAR_ID}.
	 * @returns The event, or `null` when `user` has not linked a Google account, or the link lacks a scope that
	 *   reads events (also when Google says so though the stored scopes include one).
	 * @throws {RangeError} When `eventId` or `calendarId` is empty.
	 * @throws {GoogleCalendarEventNotFoundError} When the event is not in the calendar.
	 * @throws {GoogleCalendarEventsError} As for {@link addEvent}.
	 */
	async getEvent(
		user: ChatUser,
		eventId: string,
		calendarId: string = PRIMARY_CALENDAR_ID,
	): Promise<CalendarEventDetail | null> {
		const url = eventUrl(calendarId, eventId);
		const token = await this.#token(user, READ_EVENTS_SCOPES);
		if (token === null) {
			return null;
		}
		const read = await this.#read(url, token);
		if (read === null) {
			return null;
		}
		if (read === "gone") {
			throw notFound(eventId);
		}
		const detail = detailOf(read.event, "events.get");
		if (read.etag !== null) {
			detail.etag = read.etag;
		}
		return detail;
	}

	/**
	 * Adds `event` to `user`'s calendar `calendarId`: at the instants given (shown in the calendar's own time zone),
	 * or on the dates given for an all-day event. With {@link NewCalendarEvent.meet}, Google is also asked
	 * (`conferenceDataVersion=1`) to attach a new Google Meet conference, whose link is returned as `meetUrl`.
	 *
	 * Idempotent only with {@link NewCalendarEvent.id}: when Google answers that an event of that id is already
	 * there, it is read and returned as added. Without it, calling again after a failure that happened once Google
	 * had stored the event (e.g. the connection dropped before the answer) adds a second event.
	 *
	 * @param calendarId The calendar's id; defaults to {@link PRIMARY_CALENDAR_ID}.
	 * @returns The added event, or `null` when `user` has not linked a Google account, or the link lacks a scope
	 *   that writes events (also when Google says so though the stored scopes include one).
	 * @throws {RangeError} When the time is not a {@link CalendarEventSpan} (not finite times, not real dates, or
	 *   the start not before the end), or `calendarId` or `event.id` is empty.
	 * @throws {GoogleCalendarEventsError} When the link or its access token cannot be read, the Calendar API
	 *   cannot be reached, refuses for another reason, or answers something that cannot be read; the original
	 *   error, if any, is its `cause`. Also when `event.id` is taken by an event that was deleted since.
	 */
	async addEvent(
		user: ChatUser,
		event: NewCalendarEvent,
		calendarId: string = PRIMARY_CALENDAR_ID,
	): Promise<AddedCalendarEvent | null> {
		const span = spanOf(event);
		if (span === null) {
			throw new RangeError("the event has no time");
		}
		const collection = calendarEventsUrl(calendarId);
		const existing =
			event.id === undefined ? null : eventUrl(calendarId, event.id);
		const token = await this.#token(user, EVENTS_SCOPES);
		if (token === null) {
			return null;
		}
		const body: Record<string, unknown> = {
			summary: event.title,
			...timeBody(span, false),
		};
		if (event.id !== undefined) {
			body.id = event.id;
		}
		if (event.location !== undefined) {
			body.location = event.location;
		}
		if (event.description !== undefined) {
			body.description = event.description;
		}
		const attendees = event.attendees ?? [];
		if (attendees.length > 0) {
			body.attendees = attendees.map((email) => ({ email }));
		}
		const url = new URL(collection);
		url.searchParams.set("sendUpdates", attendees.length > 0 ? "all" : "none");
		if (event.meet === true) {
			body.conferenceData = {
				createRequest: {
					// Google creates one conference per request ID, so each event needs its own.
					requestId: crypto.randomUUID(),
					conferenceSolutionKey: { type: "hangoutsMeet" },
				},
			};
			// Without it Google ignores conferenceData and adds the event without a conference.
			url.searchParams.set("conferenceDataVersion", "1");
		}
		const response = await this.#call(url, token, "events.insert", {
			method: "POST",
			headers: { "Content-Type": "application/json; charset=UTF-8" },
			body: JSON.stringify(body),
		});
		let inserted: IdentifiedEvent;
		if (response.ok) {
			inserted = await eventIn(response, "events.insert");
		} else if (response.status === 409 && existing !== null) {
			const read = await this.#read(existing, token);
			if (read === null) {
				return null;
			}
			if (read === "gone") {
				throw new GoogleCalendarEventsError(
					`the event id ${event.id} was taken by an event that is no longer in the calendar`,
				);
			}
			inserted = read.event;
		} else {
			await this.#refuse(response, "events.insert");
			return null;
		}
		const added: AddedCalendarEvent = { id: inserted.id };
		if (inserted.htmlLink !== undefined) {
			added.htmlLink = inserted.htmlLink;
		}
		const meetUrl = meetLinkOf(inserted);
		if (meetUrl !== undefined) {
			added.meetUrl = meetUrl;
		}
		return added;
	}

	/**
	 * Changes the event `eventId` of `user`'s calendar `calendarId` as `patch` says. When the event has guests,
	 * Google emails them the change (`sendUpdates=all`); otherwise nothing is sent.
	 *
	 * @param calendarId The calendar's id; defaults to {@link PRIMARY_CALENDAR_ID}.
	 * @param options `ifMatch`: the event's {@link CalendarEventDetail.etag} as it was read; the change is made only
	 *   while the event is still at that version.
	 * @returns The event as changed, or `null` when `user` has not linked a Google account, or the link lacks a
	 *   scope that writes events.
	 * @throws {RangeError} When `patch` changes nothing or its time is not a whole {@link CalendarEventSpan}, or
	 *   `eventId` or `calendarId` is empty.
	 * @throws {GoogleCalendarEventNotFoundError} When the event is not in the calendar.
	 * @throws {GoogleCalendarEventChangedError} When the event is no longer at the version `ifMatch`.
	 * @throws {GoogleCalendarEventsError} As for {@link addEvent}, including when Google refuses the change
	 *   because `user` does not organize the event.
	 */
	async updateEvent(
		user: ChatUser,
		eventId: string,
		patch: CalendarEventPatch,
		calendarId: string = PRIMARY_CALENDAR_ID,
		options: { ifMatch?: string } = {},
	): Promise<CalendarEventDetail | null> {
		const url = eventUrl(calendarId, eventId);
		const span = spanOf(patch);
		const body: Record<string, unknown> =
			span === null ? {} : timeBody(span, true);
		if (patch.title !== undefined) {
			body.summary = patch.title;
		}
		if (patch.location !== undefined) {
			body.location = patch.location;
		}
		if (patch.description !== undefined) {
			body.description = patch.description;
		}
		if (Object.keys(body).length === 0) {
			throw new RangeError("the patch changes nothing");
		}
		const token = await this.#token(user, EVENTS_SCOPES);
		if (token === null) {
			return null;
		}
		const read = await this.#read(url, token);
		if (read === null) {
			return null;
		}
		if (read === "gone") {
			throw notFound(eventId);
		}
		const ifMatch = expectVersion(read, options.ifMatch, eventId);
		const patched = await this.#patch(
			url,
			token,
			body,
			hasGuests(read.event),
			eventId,
			ifMatch,
		);
		if (patched === "conflict") {
			throw changed(eventId);
		}
		return patched === null ? null : detailOf(patched, "events.patch");
	}

	/**
	 * Deletes the event `eventId` from `user`'s calendar `calendarId`. When the event has guests, Google emails
	 * them the cancellation (`sendUpdates=all`): its organizer learns that `user` will not come, or, when `user`
	 * organizes it, the attendees learn it is cancelled. Otherwise nothing is sent.
	 *
	 * @param calendarId The calendar's id; defaults to {@link PRIMARY_CALENDAR_ID}.
	 * @param options `ifMatch`: as for {@link updateEvent}.
	 * @returns `true` when it was deleted, `false` when it was already gone (deleted before, or never there), and
	 *   `null` when `user` has not linked a Google account, or the link lacks a scope that writes events.
	 * @throws {RangeError} When `eventId` or `calendarId` is empty.
	 * @throws {GoogleCalendarEventChangedError} When the event is no longer at the version `ifMatch`.
	 * @throws {GoogleCalendarEventsError} As for {@link addEvent}.
	 */
	async deleteEvent(
		user: ChatUser,
		eventId: string,
		calendarId: string = PRIMARY_CALENDAR_ID,
		options: { ifMatch?: string } = {},
	): Promise<boolean | null> {
		const url = eventUrl(calendarId, eventId);
		const token = await this.#token(user, EVENTS_SCOPES);
		if (token === null) {
			return null;
		}
		const read = await this.#read(url, token);
		if (read === null) {
			return null;
		}
		if (read === "gone") {
			return false;
		}
		const ifMatch = expectVersion(read, options.ifMatch, eventId);
		url.searchParams.set("sendUpdates", hasGuests(read.event) ? "all" : "none");
		const response = await this.#call(url, token, "events.delete", {
			method: "DELETE",
			headers: ifMatch,
		});
		if (response.ok) {
			return true;
		}
		if (isGone(response)) {
			return false;
		}
		if (response.status === 412) {
			throw changed(eventId);
		}
		await this.#refuse(response, "events.delete");
		return null;
	}

	/**
	 * Answers the invitation to the event `eventId` of `user`'s calendar `calendarId` with `response`, and lets
	 * the organizer and the other attendees know (`sendUpdates=all`). Only `user`'s own entry among the attendees
	 * changes; the others are written back as Google answered them.
	 *
	 * @param calendarId The calendar's id; defaults to {@link PRIMARY_CALENDAR_ID}.
	 * @returns The event as answered, or `null` when `user` has not linked a Google account, or the link lacks a
	 *   scope that writes events.
	 * @throws {RangeError} When `response` is not an {@link EventResponse}, or `eventId` or `calendarId` is empty.
	 * @throws {GoogleCalendarEventNotFoundError} When the event is not in the calendar.
	 * @throws {GoogleCalendarNotAttendeeError} When `user` is not among the event's attendees, so there is no
	 *   invitation to answer.
	 * @throws {GoogleCalendarEventsError} As for {@link addEvent}, and when the event kept changing between
	 *   reading and answering.
	 */
	async respondToEvent(
		user: ChatUser,
		eventId: string,
		response: EventResponse,
		calendarId: string = PRIMARY_CALENDAR_ID,
	): Promise<CalendarEventDetail | null> {
		if (!EVENT_RESPONSES.has(response)) {
			throw new RangeError(`not an answer to an invitation: ${response}`);
		}
		const url = eventUrl(calendarId, eventId);
		const token = await this.#token(user, EVENTS_SCOPES);
		if (token === null) {
			return null;
		}
		for (let attempt = 1; ; attempt++) {
			const read = await this.#read(url, token);
			if (read === null) {
				return null;
			}
			if (read === "gone") {
				throw notFound(eventId);
			}
			const attendees = read.event.attendees ?? [];
			if (!attendees.some((attendee) => attendee?.self === true)) {
				throw new GoogleCalendarNotAttendeeError(
					`${user.platform}:${user.userId} is not an attendee of the event ${eventId}`,
				);
			}
			const body = {
				attendees: attendees.map((attendee) =>
					attendee?.self === true
						? { ...attendee, responseStatus: response }
						: attendee,
				),
			};
			// Without it an attendee added or an answer given by someone else since the read would be overwritten,
			// as the whole list is written back.
			const ifMatch =
				read.etag === null ? undefined : { "If-Match": read.etag };
			const patched = await this.#patch(
				url,
				token,
				body,
				true,
				eventId,
				ifMatch,
			);
			if (patched === "conflict") {
				if (attempt < RESPOND_ATTEMPTS) {
					continue;
				}
				throw new GoogleCalendarEventsError(
					`the event ${eventId} kept changing while the answer was written`,
				);
			}
			return patched === null ? null : detailOf(patched, "events.patch");
		}
	}

	/**
	 * Reads the event at `url` with `events.get`: `"gone"` when it is not in the calendar, `null` when the token
	 * lacks the scope.
	 */
	async #read(url: URL, token: string): Promise<ReadEvent> {
		const response = await this.#call(new URL(url), token, "events.get", {
			method: "GET",
		});
		if (!response.ok) {
			if (isGone(response)) {
				return "gone";
			}
			await this.#refuse(response, "events.get");
			return null;
		}
		const event = await eventIn(response, "events.get");
		// events.get still answers a deleted event, marked cancelled, for a while.
		if (event.status === "cancelled") {
			return "gone";
		}
		const etag = event.etag ?? response.headers.get("ETag");
		return { event, etag: etag === "" ? null : etag };
	}

	/**
	 * Writes `body` over the event at `url` with `events.patch`, sending updates to the guests when
	 * `notifyGuests`: the event as patched, `"conflict"` when `headers` carry an `If-Match` that no longer
	 * matches (412), or `null` when the token lacks the scope.
	 */
	async #patch(
		url: URL,
		token: string,
		body: Record<string, unknown>,
		notifyGuests: boolean,
		eventId: string,
		headers: Record<string, string> = {},
	): Promise<IdentifiedEvent | "conflict" | null> {
		const target = new URL(url);
		target.searchParams.set("sendUpdates", notifyGuests ? "all" : "none");
		const response = await this.#call(target, token, "events.patch", {
			method: "PATCH",
			headers: {
				"Content-Type": "application/json; charset=UTF-8",
				...headers,
			},
			body: JSON.stringify(body),
		});
		if (response.ok) {
			return eventIn(response, "events.patch");
		}
		if (isGone(response)) {
			throw notFound(eventId);
		}
		if (response.status === 412) {
			return "conflict";
		}
		await this.#refuse(response, "events.patch");
		return null;
	}

	/** Returns `user`'s access token, or `null` when they have not linked or the link lacks one of `scopes`. */
	async #token(
		user: ChatUser,
		scopes: ReadonlySet<string>,
	): Promise<string | null> {
		try {
			const link = await this.#links.find(user);
			if (link === null || !grantsAny(link.scopes, scopes)) {
				return null;
			}
			// `null` also when the user unlinked between reading the link and refreshing its token.
			return await this.#links.accessToken(user);
		} catch (error) {
			throw new GoogleCalendarEventsError(
				`the Google link of ${user.platform}:${user.userId} cannot be used`,
				{ cause: error },
			);
		}
	}

	async #call(
		url: URL,
		token: string,
		method: string,
		init: RequestInit,
	): Promise<Response> {
		const headers = new Headers(init.headers);
		headers.set("Authorization", `Bearer ${token}`);
		try {
			return await this.#fetch(url.toString(), { ...init, headers });
		} catch (error) {
			throw new GoogleCalendarEventsError(
				`Google Calendar API ${method} could not be called`,
				{ cause: error },
			);
		}
	}

	/**
	 * Returns normally when the failed `response` says the token lacks the scope, so that the caller answers
	 * `null`, and throws a {@link GoogleCalendarEventsError} otherwise.
	 */
	async #refuse(response: Response, method: string): Promise<void> {
		const reason = await errorReason(response);
		const failure = classifyGoogleFailure(response.status, reason);
		if (failure === "insufficientScope") {
			return;
		}
		throw new GoogleCalendarEventsError(
			`Google Calendar API ${method} failed: ${response.status} ${reason ?? failure}`,
		);
	}
}

/**
 * Returns the {@link GoogleCalendarEvents} over the users' links in D1 (`D1GoogleCredentials`), built on the
 * first call. While the Worker's Google secrets are not all set no one can have linked, so every call is `null`.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Calendar API.
 */
export function googleCalendarEventsFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): GoogleCalendarEvents {
	let credentials: ReturnType<typeof googleCredentialsFor> | undefined;
	// Built lazily so that a malformed GOOGLE_TOKEN_KEY fails only the call, as a GoogleCalendarEventsError.
	const built = () => {
		credentials ??= googleCredentialsFor(env, deps);
		return credentials;
	};
	return new GoogleCalendarEvents({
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

const EVENT_RESPONSES: ReadonlySet<string> = new Set<EventResponse>([
	"accepted",
	"declined",
	"tentative",
]);

const RESPONSE_STATUSES: ReadonlySet<string> = new Set<AttendeeResponseStatus>([
	"needsAction",
	"declined",
	"tentative",
	"accepted",
]);

/**
 * Returns the URL of the event `eventId` of the calendar `calendarId`.
 *
 * @throws {RangeError} When either is empty.
 */
function eventUrl(calendarId: string, eventId: string): URL {
	const collection = calendarEventsUrl(calendarId);
	if (eventId === "") {
		throw new RangeError("the event id is empty");
	}
	return new URL(`${collection}/${encodeURIComponent(eventId)}`);
}

function notFound(eventId: string): GoogleCalendarEventNotFoundError {
	return new GoogleCalendarEventNotFoundError(
		`the event ${eventId} is not in the calendar`,
	);
}

function changed(eventId: string): GoogleCalendarEventChangedError {
	return new GoogleCalendarEventChangedError(
		`the event ${eventId} changed since the version it was to be written over`,
	);
}

/**
 * Returns the `If-Match` header that makes a write apply to the version `ifMatch` alone (none when it is
 * `undefined`).
 *
 * @throws {GoogleCalendarEventChangedError} When `read` is already at another version, so that nothing is sent.
 */
function expectVersion(
	read: { etag: string | null },
	ifMatch: string | undefined,
	eventId: string,
): Record<string, string> {
	if (ifMatch === undefined) {
		return {};
	}
	if (read.etag !== null && read.etag !== ifMatch) {
		throw changed(eventId);
	}
	return { "If-Match": ifMatch };
}

/**
 * Returns the event id to pass as {@link NewCalendarEvent.id} for the event added on behalf of `key`, the same for
 * the same `key`. `key` has to name one thing to add across every thread of the calendar's owner (a thread's row
 * ids alone repeat in other threads), and change when a different event is to be added.
 *
 * @returns 64 lowercase hex digits, which are among the characters Calendar takes in an event id (`0-9a-v`).
 */
export async function calendarEventIdFor(key: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(key),
	);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** Whether Calendar answered that the event is not there: 410 for one deleted before, 404 for an unknown id. */
function isGone(response: Response): boolean {
	return response.status === 404 || response.status === 410;
}

/**
 * Whether anyone besides the user is on the event, so that a change to it should reach them: an attendee other
 * than the user, or an organizer who is someone else.
 */
function hasGuests(event: RawEvent): boolean {
	return (
		(event.attendees ?? []).some((attendee) => attendee?.self !== true) ||
		(event.organizer !== undefined && event.organizer.self !== true)
	);
}

/** Reads the event in a successful `response` of `method`. */
async function eventIn(
	response: Response,
	method: string,
): Promise<IdentifiedEvent> {
	let event: RawEvent | null;
	try {
		event = (await response.json()) as RawEvent | null;
	} catch (error) {
		throw new GoogleCalendarEventsError(
			`Google Calendar API ${method} answered without JSON`,
			{ cause: error },
		);
	}
	if (typeof event?.id !== "string" || event.id === "") {
		throw new GoogleCalendarEventsError(
			`Google Calendar API ${method} answered without the event's id`,
		);
	}
	return event as IdentifiedEvent;
}

/**
 * Returns the time `value` gives, or `null` when it gives none.
 *
 * @throws {RangeError} When it gives only part of a time, both kinds, or one that is not a span: times that are
 *   not finite, dates that are not real `YYYY-MM-DD` dates, or a start not before its end.
 */
function spanOf(value: {
	start?: number;
	end?: number;
	startDate?: string;
	endDate?: string;
}): CalendarEventSpan | null {
	const timed = value.start !== undefined || value.end !== undefined;
	const allDay = value.startDate !== undefined || value.endDate !== undefined;
	if (timed && allDay) {
		throw new RangeError("an event's time is either instants or dates");
	}
	if (timed) {
		const { start, end } = value;
		if (
			start === undefined ||
			end === undefined ||
			!Number.isFinite(start) ||
			!Number.isFinite(end) ||
			start >= end
		) {
			throw new RangeError(`not an event's time range: ${start} – ${end}`);
		}
		return { start, end };
	}
	if (allDay) {
		const { startDate, endDate } = value;
		if (
			startDate === undefined ||
			endDate === undefined ||
			!isCalendarDate(startDate) ||
			!isCalendarDate(endDate) ||
			// Zero-padded YYYY-MM-DD strings sort as the dates do.
			startDate >= endDate
		) {
			throw new RangeError(
				`not an all-day event's dates: ${startDate} – ${endDate}`,
			);
		}
		return { startDate, endDate };
	}
	return null;
}

/** Whether `value` is a real date written `YYYY-MM-DD`. */
function isCalendarDate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (match === null) {
		return false;
	}
	const [, year, month, day] = match.map(Number);
	const date = new Date(Date.UTC(year, month - 1, day));
	return (
		date.getUTCFullYear() === year &&
		date.getUTCMonth() === month - 1 &&
		date.getUTCDate() === day
	);
}

function isAllDay(span: CalendarEventSpan): span is AllDayEventSpan {
	return typeof span.startDate === "string";
}

/**
 * Returns the `start` and `end` of an event's body for `span`. With `clearOther`, the field of the other kind of
 * time is sent as `null`, since events.patch merges `start` and `end` and would otherwise keep it.
 */
function timeBody(
	span: CalendarEventSpan,
	clearOther: boolean,
): { start: object; end: object } {
	if (isAllDay(span)) {
		const other = clearOther ? { dateTime: null } : {};
		return {
			start: { date: span.startDate, ...other },
			end: { date: span.endDate, ...other },
		};
	}
	const other = clearOther ? { date: null } : {};
	return {
		start: { dateTime: new Date(span.start).toISOString(), ...other },
		end: { dateTime: new Date(span.end).toISOString(), ...other },
	};
}

/** Reads `event`, as `method` answered it, into a {@link CalendarEventDetail}. */
function detailOf(event: IdentifiedEvent, method: string): CalendarEventDetail {
	const attendees = (event.attendees ?? [])
		.filter((attendee) => attendee !== null && typeof attendee === "object")
		.map(attendeeOf);
	const self = attendees.find((attendee) => attendee.self);
	const common = {
		id: event.id,
		title: typeof event.summary === "string" ? event.summary : "",
		organizerIsSelf: event.organizer?.self === true,
		attendees,
		selfResponse: self?.responseStatus ?? null,
	};
	const detail: CalendarEventDetail = {
		...timeOf(event, method),
		...common,
	};
	if (typeof event.location === "string" && event.location !== "") {
		detail.location = event.location;
	}
	if (typeof event.description === "string" && event.description !== "") {
		detail.description = event.description;
	}
	if (typeof event.htmlLink === "string") {
		detail.htmlLink = event.htmlLink;
	}
	if (event.organizer !== undefined) {
		const organizer: { email?: string; displayName?: string } = {};
		if (typeof event.organizer.email === "string") {
			organizer.email = event.organizer.email;
		}
		if (typeof event.organizer.displayName === "string") {
			organizer.displayName = event.organizer.displayName;
		}
		detail.organizer = organizer;
	}
	return detail;
}

function timeOf(
	event: RawEvent,
	method: string,
): ({ allDay: false } & TimedEventSpan) | ({ allDay: true } & AllDayEventSpan) {
	const { start, end } = event;
	if (typeof start?.date === "string" && typeof end?.date === "string") {
		return { allDay: true, startDate: start.date, endDate: end.date };
	}
	const startAt = Date.parse(start?.dateTime ?? "");
	const endAt = Date.parse(end?.dateTime ?? "");
	if (!Number.isFinite(startAt) || !Number.isFinite(endAt)) {
		throw new GoogleCalendarEventsError(
			`Google Calendar API ${method} answered an event without a readable time`,
		);
	}
	return { allDay: false, start: startAt, end: endAt };
}

function attendeeOf(attendee: RawAttendee): CalendarEventAttendee {
	const read: CalendarEventAttendee = {
		responseStatus:
			typeof attendee.responseStatus === "string" &&
			RESPONSE_STATUSES.has(attendee.responseStatus)
				? (attendee.responseStatus as AttendeeResponseStatus)
				: "needsAction",
		self: attendee.self === true,
		organizer: attendee.organizer === true,
		optional: attendee.optional === true,
	};
	if (typeof attendee.email === "string") {
		read.email = attendee.email;
	}
	if (typeof attendee.displayName === "string") {
		read.displayName = attendee.displayName;
	}
	return read;
}

/** The Meet link of an inserted event: its `hangoutLink`, or else its conference's video entry point. */
function meetLinkOf(inserted: RawEvent): string | undefined {
	if (typeof inserted.hangoutLink === "string" && inserted.hangoutLink !== "") {
		return inserted.hangoutLink;
	}
	const video = inserted.conferenceData?.entryPoints?.find(
		(entry) => entry?.entryPointType === "video",
	);
	return typeof video?.uri === "string" && video.uri !== ""
		? video.uri
		: undefined;
}

function grantsAny(scopes: string, wanted: ReadonlySet<string>): boolean {
	return scopes.split(/\s+/).some((scope) => wanted.has(scope));
}

/** Whether the space-separated `scopes` of a Google link include one that writes calendar events. */
export function grantsCalendarEvents(scopes: string): boolean {
	return grantsAny(scopes, EVENTS_SCOPES);
}
