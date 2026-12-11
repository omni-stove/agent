import type { ChatUser } from "../types";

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
 * it, `cancelled` once the requester stopped it, or `failed` once Google refused it.
 */
export type CalendarChangeStatus = "pending" | "done" | "cancelled" | "failed";

/** A change to an event proposed on a card, as stored in the thread's `calendar_changes` table. */
export interface CalendarChange {
	id: number;
	/** Who asked; the only one who may confirm it, and whose calendar it changes. */
	createdBy: ChatUser;
	operation: CalendarChangeOperation;
	calendarId: string;
	/** The event acted on; for `create`, `null` until the event has been created. */
	eventId: string | null;
	/** What to change, as the operation reads it (a JSON object in the table). */
	changes: Record<string, unknown>;
	status: CalendarChangeStatus;
	/** The chat message ID of the card; `null` until it has been posted. */
	cardMessageId: string | null;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** When it left `pending`; `null` while it is `pending`. */
	decidedAt: number | null;
}

/** A change to propose with {@link CalendarChangeDesk.propose}. */
export interface NewCalendarChange {
	operation: CalendarChangeOperation;
	calendarId: string;
	/** Required by every operation but `create`. */
	eventId: string | null;
	changes: Record<string, unknown>;
}

/**
 * The thread's desk of changes to the requester's Google Calendar events, which records each one and shows it on a
 * card that its requester confirms before Google is called. The conversation's `calendarChanges` takes one.
 */
export interface CalendarChangeDesk {
	/**
	 * Records `change` as `pending`, asked for by `requester`.
	 *
	 * @returns The recorded change, whose card the caller posts.
	 */
	propose(
		requester: ChatUser,
		change: NewCalendarChange,
	): Promise<CalendarChange>;
}
