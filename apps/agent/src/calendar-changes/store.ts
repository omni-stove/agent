import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { EventResponse } from "../google/calendar-events";
import { DEFAULT_TIME_ZONE, type TimeZone } from "../i18n/time-zone";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";

type Row = Record<string, SqlValue>;

/**
 * What a proposed change does to a Google Calendar event: add a new one, change, delete, or answer the invitation
 * of an existing one.
 */
export type CalendarChangeOperation =
	| "create"
	| "update"
	| "delete"
	| "respond";

/**
 * Where a proposed change stands: `pending` while its card waits for the requester, then `done` once Google made
 * it, `cancelled` once the requester stopped it, or `failed` once it could not be made.
 */
export type CalendarChangeStatus = "pending" | "done" | "cancelled" | "failed";

/**
 * Why a confirmed change could not be made, which its card shows: `not_linked` when the requester's Google link
 * is gone or does not write events, `not_found` when the event is no longer in the calendar, `not_attendee` when
 * the requester is no longer invited to it, `changed` when the event was changed after the card was shown, so
 * that the card no longer shows what an update or delete would do, `in_past` when a create was confirmed after its
 * start had passed, `failed` when Google could not be reached or refused.
 */
export type CalendarChangeFailure =
	| "not_linked"
	| "not_found"
	| "not_attendee"
	| "changed"
	| "in_past"
	| "failed";

/**
 * When an event takes place: at instants (Unix epoch milliseconds, `start` < `end`), or on days (`YYYY-MM-DD`,
 * `endDate` the day after the last, as Calendar has it).
 */
export type CalendarChangeTime =
	| { start: number; end: number }
	| { startDate: string; endDate: string };

/** An event as it was read when its change was proposed, which the card shows as it stood. */
export interface CalendarEventSnapshot {
	/** Empty when the event has none. */
	title: string;
	time: CalendarChangeTime;
	location?: string;
	/** The event's page in Google Calendar. */
	link?: string;
	/** The number of the event's guests besides the requester (the organizer among them when it is someone else). */
	guests: number;
	/**
	 * The event's version (Calendar's `etag`) as it was read, which an update or delete is made only against; absent
	 * when Google answered none, or for a change proposed before it was kept.
	 */
	etag?: string;
}

/** A new event, as `create` adds it. */
export interface CalendarEventDraft {
	title: string;
	time: CalendarChangeTime;
	location?: string;
	description?: string;
}

/** What `update` changes; a field left out is kept, and an empty `location` or `description` clears it. */
export interface CalendarEventChanges {
	title?: string;
	time?: CalendarChangeTime;
	location?: string;
	description?: string;
}

/** What each operation does, as kept in the `changes` column. */
export type CalendarChangeDetails =
	| { operation: "create"; event: CalendarEventDraft }
	| {
			operation: "update";
			before: CalendarEventSnapshot;
			changes: CalendarEventChanges;
	  }
	| { operation: "delete"; before: CalendarEventSnapshot }
	| {
			operation: "respond";
			before: CalendarEventSnapshot;
			response: EventResponse;
	  };

/** A change to an event proposed on a card, as stored in the thread's `calendar_changes` table. */
export type CalendarChange = CalendarChangeDetails & {
	id: number;
	/** The requester's time zone when they asked, which the card shows the event in. */
	timeZone: TimeZone;
	/** Who asked; the only one who may confirm it, and whose calendar it changes. */
	createdBy: ChatUser;
	calendarId: string;
	/** The event acted on; for `create`, `null` until the event has been created. */
	eventId: string | null;
	status: CalendarChangeStatus;
	/** The event's page in Google Calendar once `done`, when Google answered one (never for `delete`). */
	link: string | null;
	/** Why it is `failed`; `null` otherwise. */
	failure: CalendarChangeFailure | null;
	/** The chat message ID of the card; `null` until it has been posted. */
	cardMessageId: string | null;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** When it left `pending`; `null` while it is `pending`. */
	decidedAt: number | null;
};

/** A change to record with {@link CalendarChangeStore.create}. */
export type NewCalendarChangeRecord = CalendarChangeDetails & {
	createdBy: ChatUser;
	timeZone: TimeZone;
	calendarId: string;
	/** Required by every operation but `create`. */
	eventId: string | null;
};

/** How a change left `pending`, for {@link CalendarChangeStore.decide}. */
export type CalendarChangeDecision =
	| { status: "done"; eventId?: string; link: string | null }
	| { status: "cancelled" }
	| { status: "failed"; failure: CalendarChangeFailure };

const OPERATIONS: ReadonlySet<string> = new Set<CalendarChangeOperation>([
	"create",
	"update",
	"delete",
	"respond",
]);

const STATUSES: ReadonlySet<string> = new Set<CalendarChangeStatus>([
	"pending",
	"done",
	"cancelled",
	"failed",
]);

const FAILURES: ReadonlySet<string> = new Set<CalendarChangeFailure>([
	"not_linked",
	"not_found",
	"not_attendee",
	"changed",
	"in_past",
	"failed",
]);

const RESPONSES: ReadonlySet<string> = new Set<EventResponse>([
	"accepted",
	"declined",
	"tentative",
]);

/**
 * The thread's proposed calendar changes in its SQLite (`calendar_changes`). What the operation does, the event as
 * it stood, and, once decided, the event's link or why it failed are kept together as the JSON of `changes`, since
 * the table has no column of their own for them.
 */
export class CalendarChangeStore {
	readonly #run: SqlRun;
	readonly #now: () => number;

	/** @param now Defaults to `Date.now`; tests pass a fixed clock. */
	constructor(run: SqlRun, now: () => number = Date.now) {
		this.#run = run;
		this.#now = now;
	}

	/** Records `change` as `pending` and returns it. */
	create(change: NewCalendarChangeRecord): CalendarChange {
		const [row] = this.#run(
			`INSERT INTO calendar_changes (created_by_platform, created_by_user_id, operation, calendar_id, event_id, changes, status, created_at)
			VALUES (?, ?, ?, ?, ?, ?, 'pending', ?) RETURNING *`,
			change.createdBy.platform,
			change.createdBy.userId,
			change.operation,
			change.calendarId,
			change.eventId,
			JSON.stringify({
				...detailsJson(change),
				timeZone: change.timeZone,
			}),
			this.#now(),
		);
		if (row === undefined) {
			throw new Error("inserting a calendar change returned no row");
		}
		return toChange(row);
	}

	/** Returns the change `id`, or `null` if the thread has none such. */
	get(id: number): CalendarChange | null {
		const [row] = this.#run("SELECT * FROM calendar_changes WHERE id = ?", id);
		return row === undefined ? null : toChange(row);
	}

	/** Remembers `messageId` as the change's card, which the buttons are pressed on. */
	rememberCard(id: number, messageId: string): void {
		this.#run(
			"UPDATE calendar_changes SET card_message_id = ? WHERE id = ?",
			messageId,
			id,
		);
	}

	/**
	 * Moves a change still `pending` to how it was decided, keeping the created event's ID and the event's link once
	 * `done`, or why it `failed`.
	 *
	 * @returns The change as it is now, or `null` if it is not `pending` (or not there).
	 */
	decide(id: number, decision: CalendarChangeDecision): CalendarChange | null {
		const current = this.get(id);
		if (current === null || current.status !== "pending") {
			return null;
		}
		const json: Record<string, unknown> = {
			...detailsJson(current),
			timeZone: current.timeZone,
		};
		if (decision.status === "done" && decision.link !== null) {
			json.link = decision.link;
		}
		if (decision.status === "failed") {
			json.failure = decision.failure;
		}
		const eventId =
			decision.status === "done" && decision.eventId !== undefined
				? decision.eventId
				: current.eventId;
		const [row] = this.#run(
			"UPDATE calendar_changes SET status = ?, event_id = ?, changes = ?, decided_at = ? WHERE id = ? AND status = 'pending' RETURNING *",
			decision.status,
			eventId,
			JSON.stringify(json),
			this.#now(),
			id,
		);
		return row === undefined ? null : toChange(row);
	}
}

// Stored with these keys alone, so that what the callers pass along does not leak into the JSON.
function detailsJson(details: CalendarChangeDetails): Record<string, unknown> {
	switch (details.operation) {
		case "create":
			return { event: draftJson(details.event) };
		case "update":
			return {
				before: snapshotJson(details.before),
				changes: changesJson(details.changes),
			};
		case "delete":
			return { before: snapshotJson(details.before) };
		case "respond":
			return {
				before: snapshotJson(details.before),
				response: details.response,
			};
	}
}

function timeJson(time: CalendarChangeTime): CalendarChangeTime {
	return "startDate" in time
		? { startDate: time.startDate, endDate: time.endDate }
		: { start: time.start, end: time.end };
}

function snapshotJson(snapshot: CalendarEventSnapshot): CalendarEventSnapshot {
	return withOptional(
		{
			title: snapshot.title,
			time: timeJson(snapshot.time),
			guests: snapshot.guests,
		},
		{ location: snapshot.location, link: snapshot.link, etag: snapshot.etag },
	);
}

function draftJson(draft: CalendarEventDraft): CalendarEventDraft {
	return withOptional(
		{ title: draft.title, time: timeJson(draft.time) },
		{ location: draft.location, description: draft.description },
	);
}

function changesJson(changes: CalendarEventChanges): CalendarEventChanges {
	return withOptional(
		{},
		{
			title: changes.title,
			time: changes.time === undefined ? undefined : timeJson(changes.time),
			location: changes.location,
			description: changes.description,
		},
	);
}

function withOptional<T extends object>(
	base: T,
	optional: Record<string, unknown>,
): T {
	const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
	for (const [key, value] of Object.entries(optional)) {
		if (value !== undefined) {
			out[key] = value;
		}
	}
	return out as T;
}

function toChange(row: Row): CalendarChange {
	const platform = parsePlatform(String(row.created_by_platform));
	if (platform === null) {
		throw new Error(
			`calendar change ${row.id} has an unknown platform: ${row.created_by_platform}`,
		);
	}
	const operation = String(row.operation);
	const status = String(row.status);
	if (!OPERATIONS.has(operation) || !STATUSES.has(status)) {
		throw new Error(
			`calendar change ${row.id} has an unknown operation or status: ${operation} ${status}`,
		);
	}
	const json = parseObject(row.changes);
	const details = readDetails(
		operation as CalendarChangeOperation,
		json,
		Number(row.id),
	);
	const failure =
		typeof json.failure === "string" && FAILURES.has(json.failure)
			? (json.failure as CalendarChangeFailure)
			: null;
	return {
		...details,
		id: Number(row.id),
		createdBy: { platform, userId: String(row.created_by_user_id) },
		calendarId: String(row.calendar_id),
		eventId: nullableString(row.event_id),
		status: status as CalendarChangeStatus,
		// A change proposed before the zone was kept was shown in the default one.
		timeZone:
			typeof json.timeZone === "string" ? json.timeZone : DEFAULT_TIME_ZONE,
		link: typeof json.link === "string" ? json.link : null,
		failure: status === "failed" ? (failure ?? "failed") : null,
		cardMessageId: nullableString(row.card_message_id),
		createdAt: Number(row.created_at),
		decidedAt:
			row.decided_at === null || row.decided_at === undefined
				? null
				: Number(row.decided_at),
	};
}

function readDetails(
	operation: CalendarChangeOperation,
	json: Record<string, unknown>,
	id: number,
): CalendarChangeDetails {
	const broken = () =>
		new Error(`calendar change ${id} has unreadable changes for ${operation}`);
	if (operation === "create") {
		const event = readDraft(json.event);
		if (event === null) {
			throw broken();
		}
		return { operation, event };
	}
	const before = readSnapshot(json.before);
	if (before === null) {
		throw broken();
	}
	switch (operation) {
		case "update":
			return { operation, before, changes: readChanges(json.changes) };
		case "delete":
			return { operation, before };
		case "respond": {
			const { response } = json;
			if (typeof response !== "string" || !RESPONSES.has(response)) {
				throw broken();
			}
			return { operation, before, response: response as EventResponse };
		}
	}
}

function readTime(value: unknown): CalendarChangeTime | null {
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const { start, end, startDate, endDate } = value as Record<string, unknown>;
	if (
		typeof start === "number" &&
		typeof end === "number" &&
		Number.isFinite(start) &&
		start < end
	) {
		return { start, end };
	}
	if (
		typeof startDate === "string" &&
		typeof endDate === "string" &&
		startDate < endDate
	) {
		return { startDate, endDate };
	}
	return null;
}

function readSnapshot(value: unknown): CalendarEventSnapshot | null {
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const record = value as Record<string, unknown>;
	const time = readTime(record.time);
	if (time === null || typeof record.title !== "string") {
		return null;
	}
	return withOptional(
		{
			title: record.title,
			time,
			guests:
				typeof record.guests === "number" && record.guests > 0
					? record.guests
					: 0,
		},
		{
			location: optionalString(record.location),
			link: optionalString(record.link),
			etag: optionalString(record.etag),
		},
	);
}

function readDraft(value: unknown): CalendarEventDraft | null {
	if (typeof value !== "object" || value === null) {
		return null;
	}
	const record = value as Record<string, unknown>;
	const time = readTime(record.time);
	if (time === null || typeof record.title !== "string") {
		return null;
	}
	return withOptional(
		{ title: record.title, time },
		{
			location: optionalString(record.location),
			description: optionalString(record.description),
		},
	);
}

function readChanges(value: unknown): CalendarEventChanges {
	if (typeof value !== "object" || value === null) {
		return {};
	}
	const record = value as Record<string, unknown>;
	return withOptional(
		{},
		{
			title: optionalString(record.title),
			time: readTime(record.time) ?? undefined,
			location: optionalString(record.location),
			description: optionalString(record.description),
		},
	);
}

function optionalString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function parseObject(value: SqlValue | undefined): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(String(value));
		return typeof parsed === "object" &&
			parsed !== null &&
			!Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function nullableString(value: SqlValue | undefined): string | null {
	return value === null || value === undefined ? null : String(value);
}
