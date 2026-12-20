import { startsInPast } from "../conversation/tools/calendar-change-input";
import {
	type CalendarEventDetail,
	type CalendarEventPatch,
	type CalendarEventSpan,
	calendarEventIdFor,
	type EventResponse,
	GoogleCalendarEventChangedError,
	GoogleCalendarEventNotFoundError,
	type GoogleCalendarEvents,
	GoogleCalendarEventsError,
	GoogleCalendarNotAttendeeError,
	grantsCalendarEvents,
} from "../google/calendar-events";
import type { LocaleSource } from "../i18n/locale";
import type { TimeZone } from "../i18n/time-zone";
import { mention } from "../questions/card";
import { ReferenceReadError } from "../references/types";
import type { ChatUser } from "../types";
import type { CalendarChangeActionPayload } from "./card";
import { calendarChangeWords } from "./messages";
import type {
	CalendarChange,
	CalendarChangeDecision,
	CalendarChangeFailure,
	CalendarChangeStore,
	CalendarChangeTime,
	CalendarEventChanges,
	CalendarEventDraft,
	CalendarEventSnapshot,
} from "./store";

/** Reads and writes the requester's events: `GoogleCalendarEvents` (src/google/calendar-events.ts). */
export type CalendarChangeEvents = Pick<
	GoogleCalendarEvents,
	"getEvent" | "addEvent" | "updateEvent" | "deleteEvent" | "respondToEvent"
>;

/** The users' Google links, whose scopes tell whether events can be written: `CalendarLinks` (src/google/calendar.ts). */
export interface CalendarChangeLinks {
	/**
	 * Returns the granted scopes (space-separated) of `user`'s link, or `null` when they have not linked.
	 *
	 * @throws When the link cannot be read.
	 */
	find(user: ChatUser): Promise<{ scopes: string } | null>;
}

/** What {@link CalendarChangeDesk} works with. */
export interface CalendarChangeDeskDeps {
	store: CalendarChangeStore;
	events: CalendarChangeEvents;
	links: CalendarChangeLinks;
	/** The thread's language, which the reasons told to a presser are written in. */
	locale: LocaleSource;
	/** The current time in Unix epoch milliseconds; `Date.now` when omitted. */
	now?: () => number;
}

/** A change to propose with {@link CalendarChangeDesk.propose}; the event is named by its id and calendar's id. */
export type NewCalendarChange =
	| { operation: "create"; calendarId: string; event: CalendarEventDraft }
	| {
			operation: "update";
			calendarId: string;
			eventId: string;
			changes: CalendarEventChanges;
	  }
	| { operation: "delete"; calendarId: string; eventId: string }
	| {
			operation: "respond";
			calendarId: string;
			eventId: string;
			response: EventResponse;
	  };

/**
 * Why {@link CalendarChangeDesk.propose} recorded nothing.
 *
 * - `not_linked`: the requester has no Google link that writes events.
 * - `read_failed`: the link or the event could not be read.
 * - `not_found`: the event is not in the calendar.
 * - `not_organizer`: an `update` or `delete` of an event someone else organizes.
 * - `not_attendee`: a `respond` to an event the requester is not invited to.
 * - `organizer_self`: a `respond` to an event the requester organizes.
 */
export type CalendarChangeRefusal =
	| "not_linked"
	| "read_failed"
	| "not_found"
	| "not_organizer"
	| "not_attendee"
	| "organizer_self";

/** What {@link CalendarChangeDesk.propose} did: recorded the change, whose card the caller posts, or refused. */
export type CalendarChangeProposal =
	| { kind: "proposed"; change: CalendarChange }
	| { kind: "refused"; refusal: CalendarChangeRefusal };

/**
 * How a press on a calendar change card ended up.
 *
 * - `rejected`: nothing changed; `reason` is told to the presser alone.
 * - `closed`: the change is no longer `pending`; the card is redrawn as it stands.
 * - `done`: Google made the change.
 * - `failed`: the change could not be made; the card says why.
 * - `cancelled`: the requester stopped it, and nothing was written.
 */
export type CalendarChangeOutcome =
	| { kind: "rejected"; reason: string }
	| {
			kind: "closed" | "done" | "failed" | "cancelled";
			change: CalendarChange;
	  };

/**
 * The thread's desk of changes to the requester's Google Calendar events: records each one as a proposal whose
 * card the requester confirms, and makes it with `GoogleCalendarEvents` only once they press 「実行する」.
 *
 * Keep one desk per thread: it refuses a second press on a change while the first is still being handled, which
 * only works when both reach the same desk.
 */
export class CalendarChangeDesk {
	readonly #deps: CalendarChangeDeskDeps;
	readonly #pressing = new Set<number>();

	constructor(deps: CalendarChangeDeskDeps) {
		this.#deps = deps;
	}

	/**
	 * Records `change` as `pending`, asked for by `requester`, without writing to the calendar. The requester must
	 * have a Google link that writes events. For any operation but `create`, the event is read first: the card
	 * shows it as it stands, an `update` or `delete` is refused unless the requester organizes it, and a `respond`
	 * unless they are invited to it by someone else. The card shows its times in `timeZone`, the requester's.
	 *
	 * @throws {ReferenceReadError} When the requester's link cannot be used for a reason already written for them
	 *   (the link was lost, the Worker's Google settings are broken).
	 */
	async propose(
		requester: ChatUser,
		change: NewCalendarChange,
		timeZone: TimeZone,
	): Promise<CalendarChangeProposal> {
		const linked = await this.#writesEvents(requester);
		if (linked !== "yes") {
			return { kind: "refused", refusal: linked };
		}
		const { store } = this.#deps;
		const record = {
			createdBy: requester,
			timeZone,
			calendarId: change.calendarId,
		};
		if (change.operation === "create") {
			return {
				kind: "proposed",
				change: store.create({
					...record,
					eventId: null,
					operation: "create",
					event: change.event,
				}),
			};
		}
		const read = await this.#read(requester, change.eventId, change.calendarId);
		if (typeof read === "string") {
			return { kind: "refused", refusal: read };
		}
		const before = snapshotOf(read);
		const target = { ...record, eventId: change.eventId, before };
		switch (change.operation) {
			case "update":
				if (!read.organizerIsSelf) {
					return { kind: "refused", refusal: "not_organizer" };
				}
				return {
					kind: "proposed",
					change: store.create({
						...target,
						operation: "update",
						changes: change.changes,
					}),
				};
			case "delete":
				if (!read.organizerIsSelf) {
					return { kind: "refused", refusal: "not_organizer" };
				}
				return {
					kind: "proposed",
					change: store.create({ ...target, operation: "delete" }),
				};
			case "respond":
				if (read.organizerIsSelf) {
					return { kind: "refused", refusal: "organizer_self" };
				}
				if (read.selfResponse === null) {
					return { kind: "refused", refusal: "not_attendee" };
				}
				return {
					kind: "proposed",
					change: store.create({
						...target,
						operation: "respond",
						response: change.response,
					}),
				};
		}
	}

	/**
	 * Carries out a press of a calendar change card's button by `user`. Only the requester may press. 「やめる」
	 * cancels the change without writing anything; 「実行する」 makes it with Google, and the change is then `done`,
	 * or `failed` with the reason its card shows. An update or delete is made only while the event is still as the
	 * card showed it, and is otherwise `failed` as `changed`. A create is made under an event id fixed by the change,
	 * so that it never adds a second event.
	 */
	async press(
		payload: CalendarChangeActionPayload,
		user: ChatUser,
	): Promise<CalendarChangeOutcome> {
		const words = calendarChangeWords(this.#deps.locale());
		const change = this.#deps.store.get(payload.changeId);
		if (change === null) {
			return { kind: "rejected", reason: words.unknownChange };
		}
		if (
			change.createdBy.platform !== user.platform ||
			change.createdBy.userId !== user.userId
		) {
			return {
				kind: "rejected",
				reason: words.notRequester(mention(change.createdBy)),
			};
		}
		if (this.#pressing.has(change.id)) {
			return { kind: "rejected", reason: words.pressing };
		}
		if (change.status !== "pending") {
			return { kind: "closed", change };
		}
		this.#pressing.add(change.id);
		try {
			const decision =
				payload.kind === "abort"
					? ({ status: "cancelled" } as const)
					: await this.#execute(change);
			const decided = this.#deps.store.decide(change.id, decision);
			if (decided === null) {
				// Only another desk over the same thread could have moved it; what Google did stays done.
				console.error(
					`calendar change ${change.id} was no longer pending once it was ${decision.status}`,
				);
				return this.#closed(change.id);
			}
			return { kind: decision.status, change: decided };
		} finally {
			this.#pressing.delete(change.id);
		}
	}

	/** Makes `change` with Google, and returns how it left `pending`. */
	async #execute(change: CalendarChange): Promise<CalendarChangeDecision> {
		const { events } = this.#deps;
		const user = change.createdBy;
		const failed = (failure: CalendarChangeFailure) =>
			({ status: "failed", failure }) as const;
		try {
			switch (change.operation) {
				case "create": {
					const { event } = change;
					if (
						startsInPast(
							event.time,
							(this.#deps.now ?? Date.now)(),
							change.timeZone,
						)
					) {
						return failed("in_past");
					}
					const added = await events.addEvent(
						user,
						{
							title: event.title,
							...spanOf(event.time),
							...(event.location === undefined
								? {}
								: { location: event.location }),
							...(event.description === undefined
								? {}
								: { description: event.description }),
							id: await calendarEventIdFor(
								`calendar-change:${user.platform}:${user.userId}:${change.id}:${change.createdAt}`,
							),
						},
						change.calendarId,
					);
					return added === null
						? failed("not_linked")
						: {
								status: "done",
								eventId: added.id,
								link: added.htmlLink ?? null,
							};
				}
				case "update": {
					const updated = await events.updateEvent(
						user,
						requireEventId(change),
						patchOf(change.changes),
						change.calendarId,
						versionOf(change.before),
					);
					return updated === null
						? failed("not_linked")
						: {
								status: "done",
								link: updated.htmlLink ?? change.before.link ?? null,
							};
				}
				case "delete": {
					const deleted = await events.deleteEvent(
						user,
						requireEventId(change),
						change.calendarId,
						versionOf(change.before),
					);
					if (deleted === null) {
						return failed("not_linked");
					}
					return deleted ? { status: "done", link: null } : failed("not_found");
				}
				case "respond": {
					const answered = await events.respondToEvent(
						user,
						requireEventId(change),
						change.response,
						change.calendarId,
					);
					return answered === null
						? failed("not_linked")
						: {
								status: "done",
								link: answered.htmlLink ?? change.before.link ?? null,
							};
				}
			}
		} catch (error) {
			if (error instanceof GoogleCalendarEventNotFoundError) {
				return failed("not_found");
			}
			if (error instanceof GoogleCalendarNotAttendeeError) {
				return failed("not_attendee");
			}
			if (error instanceof GoogleCalendarEventChangedError) {
				return failed("changed");
			}
			if (
				error instanceof GoogleCalendarEventsError &&
				error.cause instanceof ReferenceReadError
			) {
				return failed("not_linked");
			}
			console.error(
				`making calendar change ${change.id} (${change.operation}) failed`,
				error,
			);
			return failed("failed");
		}
	}

	/** Whether `user`'s Google link writes events, or why it is not known to. */
	async #writesEvents(
		user: ChatUser,
	): Promise<"yes" | "not_linked" | "read_failed"> {
		let link: { scopes: string } | null;
		try {
			link = await this.#deps.links.find(user);
		} catch (error) {
			if (error instanceof ReferenceReadError) {
				throw error;
			}
			console.error(
				`reading the Google link of ${user.platform}:${user.userId} failed`,
				error,
			);
			return "read_failed";
		}
		return link !== null && grantsCalendarEvents(link.scopes)
			? "yes"
			: "not_linked";
	}

	/** Reads the event the change is about, or why it cannot be. */
	async #read(
		user: ChatUser,
		eventId: string,
		calendarId: string,
	): Promise<CalendarEventDetail | "not_linked" | "read_failed" | "not_found"> {
		let read: CalendarEventDetail | null;
		try {
			read = await this.#deps.events.getEvent(user, eventId, calendarId);
		} catch (error) {
			if (error instanceof GoogleCalendarEventNotFoundError) {
				return "not_found";
			}
			if (!(error instanceof GoogleCalendarEventsError)) {
				throw error;
			}
			// Its reason (the link was lost, Google's token endpoint failed) is already written for the user.
			if (error.cause instanceof ReferenceReadError) {
				throw error.cause;
			}
			console.error(`reading the event ${eventId} to change failed`, error);
			return "read_failed";
		}
		return read === null ? "not_linked" : read;
	}

	#closed(changeId: number): CalendarChangeOutcome {
		const current = this.#deps.store.get(changeId);
		return current === null
			? {
					kind: "rejected",
					reason: calendarChangeWords(this.#deps.locale()).unknownChange,
				}
			: { kind: "closed", change: current };
	}
}

/** The event as the card shows it before the change; `guests` counts everyone who will hear of the change. */
function snapshotOf(event: CalendarEventDetail): CalendarEventSnapshot {
	const others = event.attendees.filter((attendee) => !attendee.self).length;
	const organizerElsewhere =
		!event.organizerIsSelf &&
		event.organizer !== undefined &&
		!event.attendees.some((attendee) => attendee.organizer);
	const snapshot: CalendarEventSnapshot = {
		title: event.title,
		time: event.allDay
			? { startDate: event.startDate, endDate: event.endDate }
			: { start: event.start, end: event.end },
		guests: others + (organizerElsewhere ? 1 : 0),
	};
	if (event.location !== undefined) {
		snapshot.location = event.location;
	}
	if (event.htmlLink !== undefined) {
		snapshot.link = event.htmlLink;
	}
	if (event.etag !== undefined) {
		snapshot.etag = event.etag;
	}
	return snapshot;
}

/** The `ifMatch` that makes a write apply only to the event as `before` read it. */
function versionOf(before: CalendarEventSnapshot): { ifMatch?: string } {
	return before.etag === undefined ? {} : { ifMatch: before.etag };
}

function spanOf(time: CalendarChangeTime): CalendarEventSpan {
	return "startDate" in time
		? { startDate: time.startDate, endDate: time.endDate }
		: { start: time.start, end: time.end };
}

function patchOf(changes: CalendarEventChanges): CalendarEventPatch {
	const patch: CalendarEventPatch =
		changes.time === undefined ? {} : spanOf(changes.time);
	if (changes.title !== undefined) {
		patch.title = changes.title;
	}
	if (changes.location !== undefined) {
		patch.location = changes.location;
	}
	if (changes.description !== undefined) {
		patch.description = changes.description;
	}
	return patch;
}

function requireEventId(change: CalendarChange): string {
	if (change.eventId === null) {
		throw new Error(
			`calendar change ${change.id} (${change.operation}) has no event`,
		);
	}
	return change.eventId;
}
