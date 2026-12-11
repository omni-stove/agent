import type { ChatUser } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import type { CalendarLinks } from "./calendar";

/** The narrowest OAuth scope that lets `calendarList.list` read which calendars the user shows. */
export const CALENDAR_LIST_SCOPE =
	"https://www.googleapis.com/auth/calendar.calendarlist.readonly";

// Google accepts any of these for calendarList.list; a user who granted a broader one does not have to link again.
const LIST_SCOPES = new Set([
	CALENDAR_LIST_SCOPE,
	"https://www.googleapis.com/auth/calendar.calendarlist",
	"https://www.googleapis.com/auth/calendar.readonly",
	"https://www.googleapis.com/auth/calendar",
]);

/** Calendar's `calendarList` collection of the linked account. */
export const GOOGLE_CALENDAR_LIST_URL =
	"https://www.googleapis.com/calendar/v3/users/me/calendarList";

const MAX_PAGE_SIZE = 250;
// Bounds the calls one read makes; an account shows far fewer calendars than this many pages hold.
const MAX_PAGES = 4;

/** What the user may do with a calendar, as calendarList's `accessRole` gives it. */
export type CalendarAccessRole =
	| "freeBusyReader"
	| "reader"
	| "writer"
	| "owner";

const ROLES: ReadonlySet<unknown> = new Set<CalendarAccessRole>([
	"freeBusyReader",
	"reader",
	"writer",
	"owner",
]);

/** Whether `value` is one of Calendar's {@link CalendarAccessRole}s. */
export function isCalendarAccessRole(
	value: unknown,
): value is CalendarAccessRole {
	return ROLES.has(value);
}

/** Whether a user with `role` on a calendar may add, change and delete its events. */
export function canEditCalendar(role: CalendarAccessRole): boolean {
	return role === "writer" || role === "owner";
}

/** A calendar the user shows in Google Calendar, as {@link GoogleCalendarList.listCalendars} returns it. */
export interface ListedCalendar {
	/** Calendar's id of the calendar (for the primary one, the account's email address). */
	id: string;
	/** The name the user sees: their own name for it (`summaryOverride`) if they gave one, else its title. */
	name: string;
	accessRole: CalendarAccessRole;
	/** Whether it is the account's own primary calendar. */
	primary: boolean;
}

/** Raised when the calendars could not be read for a reason other than a missing link or scope. */
export class GoogleCalendarListError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "GoogleCalendarListError";
	}
}

/** `calendarList.list`'s answer, as far as it is read here. */
interface CalendarListResponse {
	items?: {
		id?: string;
		summary?: string;
		summaryOverride?: string;
		accessRole?: string;
		primary?: boolean;
		selected?: boolean;
		hidden?: boolean;
		deleted?: boolean;
	}[];
	nextPageToken?: string;
}

/**
 * Reads, with `token`, the calendars the user shows in Google Calendar (`selected`), the primary one first and the
 * others in Google's order. The primary calendar is always included, since it is the user's own even when they
 * hide it in Google Calendar's list. `GoogleCalendarAgenda` calls it with the token it already holds.
 *
 * @param fetcher Calls the Calendar API.
 * @returns `null` when Google says the token lacks a scope that reads the calendar list.
 * @throws {GoogleCalendarListError} When the Calendar API cannot be reached, refuses for another reason, or answers
 *   something that cannot be read.
 */
export async function fetchShownCalendars(
	fetcher: typeof fetch,
	token: string,
): Promise<ListedCalendar[] | null> {
	const calendars: ListedCalendar[] = [];
	let pageToken: string | undefined;
	for (let page = 0; page < MAX_PAGES; page++) {
		const answer = await fetchPage(fetcher, token, pageToken);
		if (answer === null) {
			return null;
		}
		for (const item of answer.items ?? []) {
			const calendar = readCalendar(item);
			if (calendar !== null) {
				calendars.push(calendar);
			}
		}
		pageToken = answer.nextPageToken || undefined;
		if (pageToken === undefined) {
			break;
		}
	}
	return [
		...calendars.filter((calendar) => calendar.primary),
		...calendars.filter((calendar) => !calendar.primary),
	];
}

async function fetchPage(
	fetcher: typeof fetch,
	token: string,
	pageToken: string | undefined,
): Promise<CalendarListResponse | null> {
	const url = new URL(GOOGLE_CALENDAR_LIST_URL);
	url.searchParams.set("maxResults", String(MAX_PAGE_SIZE));
	if (pageToken !== undefined) {
		url.searchParams.set("pageToken", pageToken);
	}
	let response: Response;
	try {
		response = await fetcher(url.toString(), {
			headers: { Authorization: `Bearer ${token}` },
		});
	} catch (error) {
		throw new GoogleCalendarListError(
			"Google Calendar API calendarList.list could not be called",
			{ cause: error },
		);
	}
	if (!response.ok) {
		const reason = await errorReason(response);
		const failure = classifyGoogleFailure(response.status, reason);
		if (failure === "insufficientScope") {
			return null;
		}
		throw new GoogleCalendarListError(
			`Google Calendar API calendarList.list failed: ${response.status} ${reason ?? failure}`,
		);
	}
	let body: CalendarListResponse | null;
	try {
		body = (await response.json()) as CalendarListResponse | null;
	} catch (error) {
		throw new GoogleCalendarListError(
			"Google Calendar API calendarList.list answered without JSON",
			{ cause: error },
		);
	}
	if (
		body === null ||
		typeof body !== "object" ||
		(body.items !== undefined && !Array.isArray(body.items))
	) {
		throw new GoogleCalendarListError(
			"Google Calendar API calendarList.list answered without a list of calendars",
		);
	}
	return body;
}

/**
 * Reads one item of `calendarList.list`.
 *
 * @returns `null` for a calendar the user does not show, or an item without an id or a known access role.
 */
function readCalendar(
	item: NonNullable<CalendarListResponse["items"]>[number],
): ListedCalendar | null {
	if (
		typeof item?.id !== "string" ||
		item.id === "" ||
		item.deleted === true ||
		!isCalendarAccessRole(item.accessRole)
	) {
		return null;
	}
	const primary = item.primary === true;
	if (!primary && (item.selected !== true || item.hidden === true)) {
		return null;
	}
	const name = [item.summaryOverride, item.summary].find(
		(value): value is string =>
			typeof value === "string" && value.trim() !== "",
	);
	return {
		id: item.id,
		name: name ?? item.id,
		accessRole: item.accessRole,
		primary,
	};
}

/**
 * Reads which calendars a user shows in the Google Calendar of the account they linked, with Calendar's
 * `calendarList.list`.
 *
 * Needs {@link CALENDAR_LIST_SCOPE} (or a broader Calendar scope) and the Calendar API enabled on the Google Cloud
 * project.
 */
export class GoogleCalendarList {
	readonly #links: CalendarLinks;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Calendar API. */
	constructor(deps: { links: CalendarLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns the calendars `user` shows in Google Calendar, as {@link fetchShownCalendars} reads them.
	 *
	 * @returns `null` when `user` has not linked a Google account, or the link lacks a scope that reads the
	 *   calendar list (also when Google says so though the stored scopes include one).
	 * @throws {GoogleCalendarListError} When the link or its access token cannot be read, or the Calendar API
	 *   fails; the original error, if any, is its `cause`.
	 */
	async listCalendars(user: ChatUser): Promise<ListedCalendar[] | null> {
		let token: string | null;
		try {
			const link = await this.#links.find(user);
			if (link === null || !grantsCalendarList(link.scopes)) {
				return null;
			}
			// `null` also when the user unlinked between reading the link and refreshing its token.
			token = await this.#links.accessToken(user);
		} catch (error) {
			throw new GoogleCalendarListError(
				`the Google link of ${user.platform}:${user.userId} cannot be used`,
				{ cause: error },
			);
		}
		return token === null ? null : fetchShownCalendars(this.#fetch, token);
	}
}

/** Whether the space-separated `scopes` of a Google link include one that reads the calendar list. */
export function grantsCalendarList(scopes: string): boolean {
	return scopes.split(/\s+/).some((scope) => LIST_SCOPES.has(scope));
}
