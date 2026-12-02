import type { ChatUser, Env } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import {
	type GoogleCredentialsDeps,
	googleCredentialsFor,
} from "./credentials";

/** Calendar's `freeBusy.query`. */
export const GOOGLE_FREEBUSY_URL =
	"https://www.googleapis.com/calendar/v3/freeBusy";

/** The narrowest OAuth scope that lets `freeBusy.query` read the linked account's calendar. */
export const CALENDAR_FREEBUSY_SCOPE =
	"https://www.googleapis.com/auth/calendar.freebusy";

// Google accepts any of these for freeBusy.query; a user who granted a broader one does not have to link again.
const FREEBUSY_SCOPES = new Set([
	CALENDAR_FREEBUSY_SCOPE,
	"https://www.googleapis.com/auth/calendar.events.freebusy",
	"https://www.googleapis.com/auth/calendar.readonly",
	"https://www.googleapis.com/auth/calendar",
]);

/** A busy interval in the user's primary calendar, in Unix epoch milliseconds, `start` < `end`. */
export interface BusyInterval {
	start: number;
	end: number;
}

/**
 * The linked Google accounts the calendar reads with: `D1GoogleCredentials` in the Worker, a fake in tests.
 */
export interface CalendarLinks {
	/** Returns the granted scopes (space-separated) of `user`'s link, or `null` when they have not linked. */
	find(user: ChatUser): Promise<{ scopes: string } | null>;
	/**
	 * Returns a fresh access token for `user`, or `null` when they have not linked.
	 *
	 * @throws When the token cannot be refreshed.
	 */
	accessToken(user: ChatUser): Promise<string | null>;
}

/** Raised when the busy intervals could not be read for a reason other than a missing link or scope. */
export class GoogleCalendarError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "GoogleCalendarError";
	}
}

/** `freeBusy.query`'s answer, as far as it is read here. */
interface FreeBusyResponse {
	calendars?: Record<
		string,
		{
			busy?: { start?: string; end?: string }[];
			errors?: { domain?: string; reason?: string }[];
		}
	>;
}

/**
 * Reads when a user is busy from the primary calendar of the Google account they linked, with `freeBusy.query`
 * (`POST https://www.googleapis.com/calendar/v3/freeBusy`), which tells busy from free without the events'
 * titles or attendees.
 *
 * Needs {@link CALENDAR_FREEBUSY_SCOPE} (or a broader Calendar scope) on the link and the Calendar API enabled
 * on the Google Cloud project.
 */
export class GoogleCalendar {
	readonly #links: CalendarLinks;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Calendar API. */
	constructor(deps: { links: CalendarLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns the busy intervals of `user`'s primary calendar that overlap `[from, to)`, in ascending order of
	 * start. Google clips them to the range, and may join overlapping events into one interval.
	 *
	 * @param range Unix epoch milliseconds, `from` < `to`.
	 * @returns `null` when `user` has not linked a Google account, or the link lacks a scope that reads free/busy
	 *   (also when Google says so though the stored scopes include one, e.g. after the user revoked it).
	 * @throws {GoogleCalendarError} When the link or its access token cannot be read (the refresh token was
	 *   revoked, Google's token endpoint failed, …), the Calendar API cannot be reached, refuses for another
	 *   reason, or answers something that cannot be read; the original error is its `cause`.
	 */
	async busyIntervals(
		user: ChatUser,
		range: { from: number; to: number },
	): Promise<BusyInterval[] | null> {
		let token: string | null;
		try {
			const link = await this.#links.find(user);
			if (link === null || !grantsFreeBusy(link.scopes)) {
				return null;
			}
			token = await this.#links.accessToken(user);
		} catch (error) {
			throw new GoogleCalendarError(
				`the Google link of ${user.platform}:${user.userId} cannot be used`,
				{ cause: error },
			);
		}
		// The user unlinked between reading the link and refreshing its token.
		if (token === null) {
			return null;
		}
		let response: Response;
		try {
			response = await this.#fetch(GOOGLE_FREEBUSY_URL, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json; charset=UTF-8",
				},
				body: JSON.stringify({
					timeMin: new Date(range.from).toISOString(),
					timeMax: new Date(range.to).toISOString(),
					items: [{ id: "primary" }],
				}),
			});
		} catch (error) {
			throw new GoogleCalendarError("Google Calendar API could not be called", {
				cause: error,
			});
		}
		if (!response.ok) {
			const reason = await errorReason(response);
			const failure = classifyGoogleFailure(response.status, reason);
			if (failure === "insufficientScope") {
				return null;
			}
			throw new GoogleCalendarError(
				`Google Calendar API freeBusy failed: ${response.status} ${reason ?? failure}`,
			);
		}
		let body: FreeBusyResponse;
		try {
			body = (await response.json()) as FreeBusyResponse;
		} catch (error) {
			throw new GoogleCalendarError(
				"Google Calendar API freeBusy answered without JSON",
				{ cause: error },
			);
		}
		const calendar = body?.calendars?.primary;
		if (calendar === undefined) {
			throw new GoogleCalendarError(
				"Google Calendar API freeBusy answered without the primary calendar",
			);
		}
		// freeBusy answers 200 and reports a calendar it could not read in `errors`; an empty `busy` then would
		// read as "free all along".
		if (calendar.errors !== undefined && calendar.errors.length > 0) {
			const reasons = calendar.errors.map((error) => error.reason).join(", ");
			throw new GoogleCalendarError(
				`Google Calendar API freeBusy could not read the primary calendar: ${reasons}`,
			);
		}
		const intervals: BusyInterval[] = [];
		for (const busy of calendar.busy ?? []) {
			const start = Date.parse(busy.start ?? "");
			const end = Date.parse(busy.end ?? "");
			if (Number.isNaN(start) || Number.isNaN(end)) {
				throw new GoogleCalendarError(
					`Google Calendar API freeBusy answered an unreadable interval: ${busy.start} – ${busy.end}`,
				);
			}
			if (start < end) {
				intervals.push({ start, end });
			}
		}
		return intervals.sort((a, b) => a.start - b.start);
	}
}

/**
 * Returns the {@link GoogleCalendar} over the users' links in D1 (`D1GoogleCredentials`), built on the first
 * read. While the Worker's Google secrets are not all set no one can have linked, so every read is `null`.
 *
 * @param deps As for `googleCredentialsFor`; `fetch` is also used for the Calendar API.
 */
export function googleCalendarFor(
	env: Env,
	deps: GoogleCredentialsDeps,
): GoogleCalendar {
	let credentials: ReturnType<typeof googleCredentialsFor> | undefined;
	// Built lazily so that a malformed GOOGLE_TOKEN_KEY fails only the read, as a GoogleCalendarError, rather
	// than whatever builds the calendar.
	const built = () => {
		credentials ??= googleCredentialsFor(env, deps);
		return credentials;
	};
	return new GoogleCalendar({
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

function grantsFreeBusy(scopes: string): boolean {
	return scopes.split(/\s+/).some((scope) => FREEBUSY_SCOPES.has(scope));
}
