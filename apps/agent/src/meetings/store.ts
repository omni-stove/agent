import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { TimeZone } from "../i18n/time-zone";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";
import type { MeetingSlot } from "./slots";

type Row = Record<string, SqlValue>;

/**
 * Where a meeting proposal stands: `proposed` while its card offers candidates, `scheduled` once an event was
 * added to the requester's calendar, `cancelled` once the requester stopped it.
 */
export type MeetingStatus = "proposed" | "scheduled" | "cancelled";

/** A meeting the thread was asked to find a time for, as stored in its `meeting_proposals` table. */
export interface MeetingProposal {
	id: number;
	/** Who asked; the only one who may press the card's buttons, and whose calendar the event goes in. */
	requestedBy: ChatUser;
	title: string;
	durationMinutes: number;
	/** The others to meet, without the requester. */
	attendees: ChatUser[];
	/** The slots the card offers, earliest first. */
	candidates: MeetingSlot[];
	/** The chat message ID of the card; `null` until it has been posted. */
	cardMessageId: string | null;
	status: MeetingStatus;
	/** The chosen slot once `scheduled`; `null` otherwise. */
	scheduledSlot: MeetingSlot | null;
	/** Calendar's event ID once `scheduled`. */
	calendarEventId: string | null;
	/** The event's page in Google Calendar, when Google answered one. */
	calendarUrl: string | null;
	/** The event's Google Meet link, when Google answered one. */
	meetUrl: string | null;
	/** Whether the requester asked for a minutes document to go with the event. */
	minutesDoc: boolean;
	/**
	 * The minutes document's link once it was created; it can be set while still `proposed`, when the document was
	 * created but the event could not be added, so that the next press uses it rather than creating another.
	 */
	minutesUrl: string | null;
	/** The slot the minutes document was written for; `null` while there is no document. */
	minutesSlot: MeetingSlot | null;
	/** The requester's time zone when they asked, which the slots are found and shown in. */
	timeZone: TimeZone;
	/** Unix epoch milliseconds. */
	createdAt: number;
	updatedAt: number;
}

/** A proposal to record with {@link MeetingStore.create}. */
export interface NewMeetingProposal {
	requestedBy: ChatUser;
	title: string;
	durationMinutes: number;
	attendees: readonly ChatUser[];
	candidates: readonly MeetingSlot[];
	/** Whether to create a minutes document when the event is added; defaults to `false`. */
	minutesDoc?: boolean;
	timeZone: TimeZone;
}

/**
 * The thread's meeting proposals in its SQLite (`meeting_proposals`).
 *
 * Once scheduled, `candidates` holds the chosen slot alone, since the table has no column of its own for it.
 */
export class MeetingStore {
	readonly #run: SqlRun;
	readonly #now: () => number;

	/** @param now Defaults to `Date.now`; tests pass a fixed clock. */
	constructor(run: SqlRun, now: () => number = Date.now) {
		this.#run = run;
		this.#now = now;
	}

	/** Records `proposal` as `proposed` and returns it. */
	create(proposal: NewMeetingProposal): MeetingProposal {
		const now = this.#now();
		const [row] = this.#run(
			`INSERT INTO meeting_proposals (requested_by_platform, requested_by_user_id, title, duration_minutes, attendees, candidates, minutes_doc, time_zone, status, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?) RETURNING *`,
			proposal.requestedBy.platform,
			proposal.requestedBy.userId,
			proposal.title,
			proposal.durationMinutes,
			JSON.stringify(proposal.attendees.map(chatUser)),
			JSON.stringify(proposal.candidates.map(slot)),
			proposal.minutesDoc === true ? 1 : 0,
			proposal.timeZone,
			now,
			now,
		);
		if (row === undefined) {
			throw new Error("inserting a meeting proposal returned no row");
		}
		return toProposal(row);
	}

	/** Returns the proposal `id`, or `null` if the thread has none such. */
	get(id: number): MeetingProposal | null {
		const [row] = this.#run("SELECT * FROM meeting_proposals WHERE id = ?", id);
		return row === undefined ? null : toProposal(row);
	}

	/** Remembers `messageId` as the proposal's card, which the buttons are pressed on. */
	rememberCard(id: number, messageId: string): void {
		this.#run(
			"UPDATE meeting_proposals SET card_message_id = ?, updated_at = ? WHERE id = ?",
			messageId,
			this.#now(),
			id,
		);
	}

	/**
	 * Replaces the candidates of a proposal still `proposed`.
	 *
	 * @returns The proposal as it is now, or `null` if it is not `proposed` (or not there).
	 */
	replaceCandidates(
		id: number,
		candidates: readonly MeetingSlot[],
	): MeetingProposal | null {
		const [row] = this.#run(
			"UPDATE meeting_proposals SET candidates = ?, updated_at = ? WHERE id = ? AND status = 'proposed' RETURNING *",
			JSON.stringify(candidates.map(slot)),
			this.#now(),
			id,
		);
		return row === undefined ? null : toProposal(row);
	}

	/**
	 * Remembers `url` as the minutes document of a proposal still `proposed`, written for `chosen`, before its event
	 * is added.
	 *
	 * @returns The proposal as it is now, or `null` if it is not `proposed` (or not there).
	 */
	rememberMinutes(
		id: number,
		url: string,
		chosen: MeetingSlot,
	): MeetingProposal | null {
		const [row] = this.#run(
			"UPDATE meeting_proposals SET minutes_url = ?, minutes_start = ?, minutes_end = ?, updated_at = ? WHERE id = ? AND status = 'proposed' RETURNING *",
			url,
			chosen.start,
			chosen.end,
			this.#now(),
			id,
		);
		return row === undefined ? null : toProposal(row);
	}

	/**
	 * Marks a proposal still `proposed` as `scheduled` at `chosen`, with the event added for it. A minutes document
	 * remembered for another slot is dropped, as the event does not link it.
	 *
	 * @param event The added event's ID, its page in Google Calendar and its Google Meet link, each URL `null` when
	 *   Google answered none.
	 * @returns The proposal as it is now, or `null` if it is not `proposed` (or not there).
	 */
	schedule(
		id: number,
		chosen: MeetingSlot,
		event: { id: string; url: string | null; meetUrl?: string | null },
	): MeetingProposal | null {
		const [row] = this.#run(
			"UPDATE meeting_proposals SET status = 'scheduled', candidates = ?, calendar_event_id = ?, calendar_url = ?, meet_url = ?, minutes_url = CASE WHEN minutes_start = ? AND minutes_end = ? THEN minutes_url END, minutes_end = CASE WHEN minutes_start = ? AND minutes_end = ? THEN minutes_end END, minutes_start = CASE WHEN minutes_start = ? AND minutes_end = ? THEN minutes_start END, updated_at = ? WHERE id = ? AND status = 'proposed' RETURNING *",
			JSON.stringify([slot(chosen)]),
			event.id,
			event.url,
			event.meetUrl ?? null,
			chosen.start,
			chosen.end,
			chosen.start,
			chosen.end,
			chosen.start,
			chosen.end,
			this.#now(),
			id,
		);
		return row === undefined ? null : toProposal(row);
	}

	/**
	 * Marks a proposal still `proposed` as `cancelled`.
	 *
	 * @returns The proposal as it is now, or `null` if it is not `proposed` (or not there).
	 */
	cancel(id: number): MeetingProposal | null {
		const [row] = this.#run(
			"UPDATE meeting_proposals SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'proposed' RETURNING *",
			this.#now(),
			id,
		);
		return row === undefined ? null : toProposal(row);
	}
}

// Stored with these keys alone, so that what the callers pass along does not leak into the JSON.
function chatUser(user: ChatUser): ChatUser {
	return { platform: user.platform, userId: user.userId };
}

function slot(value: MeetingSlot): MeetingSlot {
	return { start: value.start, end: value.end };
}

function toProposal(row: Row): MeetingProposal {
	const platform = parsePlatform(String(row.requested_by_platform));
	if (platform === null) {
		throw new Error(
			`meeting proposal ${row.id} has an unknown platform: ${row.requested_by_platform}`,
		);
	}
	const status = String(row.status) as MeetingStatus;
	const candidates = parseSlots(row.candidates);
	return {
		id: Number(row.id),
		requestedBy: { platform, userId: String(row.requested_by_user_id) },
		title: String(row.title),
		durationMinutes: Number(row.duration_minutes),
		attendees: parseUsers(row.attendees),
		candidates: status === "scheduled" ? [] : candidates,
		cardMessageId: nullableString(row.card_message_id),
		status,
		scheduledSlot: status === "scheduled" ? (candidates[0] ?? null) : null,
		calendarEventId: nullableString(row.calendar_event_id),
		calendarUrl: nullableString(row.calendar_url),
		meetUrl: nullableString(row.meet_url),
		timeZone: String(row.time_zone),
		minutesDoc: Number(row.minutes_doc) === 1,
		minutesUrl: nullableString(row.minutes_url),
		minutesSlot:
			row.minutes_start === null ||
			row.minutes_start === undefined ||
			row.minutes_end === null ||
			row.minutes_end === undefined
				? null
				: { start: Number(row.minutes_start), end: Number(row.minutes_end) },
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};
}

function nullableString(value: SqlValue | undefined): string | null {
	return value === null || value === undefined ? null : String(value);
}

function parseJsonArray(value: SqlValue | undefined): unknown[] {
	try {
		const parsed: unknown = JSON.parse(String(value));
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

// An element that does not read as expected is skipped rather than thrown, so one bad row cannot break the card.
function parseUsers(value: SqlValue | undefined): ChatUser[] {
	return parseJsonArray(value).flatMap((item): ChatUser[] => {
		if (typeof item !== "object" || item === null) {
			return [];
		}
		const { platform, userId } = item as Record<string, unknown>;
		const parsed = parsePlatform(String(platform));
		return parsed === null || typeof userId !== "string" || userId === ""
			? []
			: [{ platform: parsed, userId }];
	});
}

function parseSlots(value: SqlValue | undefined): MeetingSlot[] {
	return parseJsonArray(value).flatMap((item): MeetingSlot[] => {
		if (typeof item !== "object" || item === null) {
			return [];
		}
		const { start, end } = item as Record<string, unknown>;
		return typeof start === "number" &&
			typeof end === "number" &&
			Number.isFinite(start) &&
			start < end
			? [{ start, end }]
			: [];
	});
}
