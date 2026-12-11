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

/** The narrowest OAuth scope that lets `events.insert` and `events.delete` write the user's calendars. */
export const CALENDAR_EVENTS_SCOPE =
	"https://www.googleapis.com/auth/calendar.events";

// Google accepts either for events.insert/delete; a user who granted the broader one does not have to link again.
const EVENTS_SCOPES = new Set([
	CALENDAR_EVENTS_SCOPE,
	"https://www.googleapis.com/auth/calendar",
]);

/** An event to add to a calendar. */
export interface NewCalendarEvent {
	/** The event's title (`summary`). */
	title: string;
	/** Unix epoch milliseconds, `start` < `end`. */
	start: number;
	end: number;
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
}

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

/** Raised when an event could not be written for a reason other than a missing link or scope. */
export class GoogleCalendarEventsError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "GoogleCalendarEventsError";
	}
}

/** `events.insert`'s answer, as far as it is read here. */
interface InsertedEvent {
	id?: string;
	htmlLink?: string;
	hangoutLink?: string;
	conferenceData?: {
		entryPoints?: { entryPointType?: string; uri?: string }[];
	};
}

/**
 * Adds events to and deletes them from a calendar (the primary one unless another is named) of the Google account
 * a user linked, with
 * Calendar's `events.insert` and `events.delete`. Invitations are sent only to the attendees an added event names
 * ({@link NewCalendarEvent.attendees}); deleting sends no update.
 *
 * Needs {@link CALENDAR_EVENTS_SCOPE} (or the full Calendar scope) on the link and the Calendar API enabled on
 * the Google Cloud project.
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
	 * Adds `event` to `user`'s calendar `calendarId`, at the instants given (shown in the calendar's own time zone). With
	 * {@link NewCalendarEvent.meet}, Google is also asked (`conferenceDataVersion=1`) to attach a new Google Meet
	 * conference, whose link is returned as `meetUrl`.
	 *
	 * Not idempotent: calling it again after a failure that happened once Google had stored the event (e.g. the
	 * connection dropped before the answer) adds a second event.
	 *
	 * @param calendarId The calendar's id; defaults to {@link PRIMARY_CALENDAR_ID}.
	 * @returns The added event, or `null` when `user` has not linked a Google account, or the link lacks a scope
	 *   that writes events (also when Google says so though the stored scopes include one).
	 * @throws {RangeError} When `start` or `end` is not a finite time or `start` is not before `end`, or
	 *   `calendarId` is empty.
	 * @throws {GoogleCalendarEventsError} When the link or its access token cannot be read, the Calendar API
	 *   cannot be reached, refuses for another reason, or answers something that cannot be read; the original
	 *   error, if any, is its `cause`.
	 */
	async addEvent(
		user: ChatUser,
		event: NewCalendarEvent,
		calendarId: string = PRIMARY_CALENDAR_ID,
	): Promise<AddedCalendarEvent | null> {
		if (
			!Number.isFinite(event.start) ||
			!Number.isFinite(event.end) ||
			event.start >= event.end
		) {
			throw new RangeError(
				`not an event's time range: ${event.start} – ${event.end}`,
			);
		}
		const collection = calendarEventsUrl(calendarId);
		const token = await this.#token(user);
		if (token === null) {
			return null;
		}
		const body: Record<string, unknown> = {
			summary: event.title,
			start: { dateTime: new Date(event.start).toISOString() },
			end: { dateTime: new Date(event.end).toISOString() },
		};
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
		if (!response.ok) {
			await this.#refuse(response, "events.insert");
			return null;
		}
		let inserted: InsertedEvent | null;
		try {
			inserted = (await response.json()) as InsertedEvent | null;
		} catch (error) {
			throw new GoogleCalendarEventsError(
				"Google Calendar API events.insert answered without JSON",
				{ cause: error },
			);
		}
		if (typeof inserted?.id !== "string" || inserted.id === "") {
			throw new GoogleCalendarEventsError(
				"Google Calendar API events.insert answered without the event's id",
			);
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
	 * Deletes the event `eventId` from `user`'s calendar `calendarId`.
	 *
	 * @param calendarId The calendar's id; defaults to {@link PRIMARY_CALENDAR_ID}.
	 * @returns `true` when it was deleted, `false` when it was already gone (deleted before, or never there), and
	 *   `null` when `user` has not linked a Google account, or the link lacks a scope that writes events.
	 * @throws {RangeError} When `eventId` or `calendarId` is empty.
	 * @throws {GoogleCalendarEventsError} As for {@link addEvent}.
	 */
	async deleteEvent(
		user: ChatUser,
		eventId: string,
		calendarId: string = PRIMARY_CALENDAR_ID,
	): Promise<boolean | null> {
		if (eventId === "") {
			throw new RangeError("the event id to delete is empty");
		}
		const collection = calendarEventsUrl(calendarId);
		const token = await this.#token(user);
		if (token === null) {
			return null;
		}
		const url = new URL(`${collection}/${encodeURIComponent(eventId)}`);
		url.searchParams.set("sendUpdates", "none");
		const response = await this.#call(url, token, "events.delete", {
			method: "DELETE",
		});
		if (response.ok) {
			return true;
		}
		// Calendar answers 410 for an event deleted before and 404 for an id it does not know; either way the
		// event is not in the calendar, which is what the caller wants.
		if (response.status === 404 || response.status === 410) {
			return false;
		}
		await this.#refuse(response, "events.delete");
		return null;
	}

	/** Returns `user`'s access token, or `null` when they have not linked or the link lacks the scope. */
	async #token(user: ChatUser): Promise<string | null> {
		try {
			const link = await this.#links.find(user);
			if (link === null || !grantsCalendarEvents(link.scopes)) {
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

/** The Meet link of an inserted event: its `hangoutLink`, or else its conference's video entry point. */
function meetLinkOf(inserted: InsertedEvent): string | undefined {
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

/** Whether the space-separated `scopes` of a Google link include one that writes calendar events. */
export function grantsCalendarEvents(scopes: string): boolean {
	return scopes.split(/\s+/).some((scope) => EVENTS_SCOPES.has(scope));
}
