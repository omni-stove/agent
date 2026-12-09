import type { BusyInterval } from "../google/calendar";
import type {
	AddedCalendarEvent,
	NewCalendarEvent,
} from "../google/calendar-events";
import type { LocaleSource } from "../i18n/locale";
import { mention } from "../questions/card";
import type { ChatUser } from "../types";
import {
	formatSlot,
	type MeetingActionPayload,
	type MeetingCardNotes,
} from "./card";
import { meetingWords } from "./messages";
import {
	freeSlots,
	type MeetingRange,
	type MeetingSlot,
	overlapsAny,
} from "./slots";
import type { MeetingProposal, MeetingStore } from "./store";

/** Reads a user's busy intervals: `GoogleCalendar` (src/google/calendar.ts). */
export interface MeetingCalendar {
	/**
	 * Returns `user`'s busy intervals overlapping `[from, to)`, or `null` when they have no Google link that reads
	 * free/busy.
	 *
	 * @throws When the calendar could not be read for another reason.
	 */
	busyIntervals(
		user: ChatUser,
		range: { from: number; to: number },
	): Promise<BusyInterval[] | null>;
}

/** Adds the chosen slot to the requester's calendar: `GoogleCalendarEvents` (src/google/calendar-events.ts). */
export interface MeetingEvents {
	/**
	 * Adds `event` to `user`'s primary calendar, inviting its attendees.
	 *
	 * @returns `null` when `user` has no Google link that writes events.
	 * @throws When the event could not be added for another reason.
	 */
	addEvent(
		user: ChatUser,
		event: NewCalendarEvent,
	): Promise<AddedCalendarEvent | null>;
}

/** The users' linked Google accounts, whose address an attendee is invited at: `bookingGoogleLinksFor(env)`. */
export interface MeetingGoogleLinks {
	/**
	 * Returns `user`'s linked account, or `null` if they have not linked.
	 *
	 * @throws When the link cannot be read.
	 */
	find(user: ChatUser): Promise<{ googleEmail: string } | null>;
}

/** What {@link MeetingDesk} works with. */
export interface MeetingDeskDeps {
	store: MeetingStore;
	calendar: MeetingCalendar;
	events: MeetingEvents;
	links: MeetingGoogleLinks;
	/** The thread's language, which the reasons and notices are written in. */
	locale: LocaleSource;
	/** Defaults to `Date.now`; tests pass a fixed clock. */
	now?: () => number;
}

/**
 * An attendee whose free/busy could not be read, so the candidates do not take them into account: `not_linked`
 * when they have no Google link that reads free/busy, `failed` when reading it failed.
 */
export interface UnknownAvailability {
	user: ChatUser;
	reason: "not_linked" | "failed";
}

/** What {@link MeetingDesk.propose} is asked for. */
export interface MeetingRequest {
	title: string;
	durationMinutes: number;
	/** The others to meet; the requester is left out if listed. */
	attendees: readonly ChatUser[];
	range: MeetingRange;
}

/**
 * What {@link MeetingDesk.propose} found: the candidates, earliest first, and who they could not take into
 * account. `proposal` is the recorded proposal, or `null` when there was no candidate and nothing was recorded.
 */
export interface MeetingProposalResult {
	proposal: MeetingProposal | null;
	candidates: MeetingSlot[];
	unknown: UnknownAvailability[];
}

/**
 * How a press on a meeting card ended up.
 *
 * - `rejected`: nothing changed; `reason` is told to the presser alone.
 * - `closed`: the proposal is no longer `proposed`; the card is redrawn as it stands.
 * - `taken`: the pressed slot was no longer free for everyone; the card is redrawn with the remaining candidates.
 * - `scheduled`: the event was added to the requester's calendar and the attendees invited.
 * - `cancelled`: the requester stopped the proposal.
 *
 * `notes` is what the redrawn card shows besides the proposal.
 */
export type MeetingOutcome =
	| { kind: "rejected"; reason: string }
	| {
			kind: "closed" | "taken" | "scheduled" | "cancelled";
			proposal: MeetingProposal;
			notes: MeetingCardNotes;
	  };

/**
 * Finds times for a thread's meetings and schedules the one the requester picks: reads the attendees' free/busy,
 * offers the slots everyone is free at as a card's buttons, and, on a press, reads them again and adds the slot to
 * the requester's primary calendar with invitations to the attendees.
 *
 * Keep one desk per thread: it refuses a second press on a proposal while the first is still being handled, which
 * only works when both reach the same desk.
 */
export class MeetingDesk {
	readonly #deps: MeetingDeskDeps;
	readonly #now: () => number;
	readonly #pressing = new Set<number>();

	constructor(deps: MeetingDeskDeps) {
		this.#deps = deps;
		this.#now = deps.now ?? Date.now;
	}

	/**
	 * Lists the slots in `request.range` at which the requester and every attendee are free (see `freeSlots`) and,
	 * when there is any, records them as a proposal. An attendee whose free/busy cannot be read is not waited for:
	 * they are returned in `unknown` and the candidates go on without them.
	 */
	async propose(
		requester: ChatUser,
		request: MeetingRequest,
	): Promise<MeetingProposalResult> {
		const attendees = othersThan(requester, request.attendees);
		const { busy, unknown } = await this.#readBusy(
			[requester, ...attendees],
			request.range,
		);
		const candidates = freeSlots({
			range: request.range,
			durationMs: request.durationMinutes * 60 * 1000,
			busy,
			now: this.#now(),
		});
		if (candidates.length === 0) {
			return { proposal: null, candidates, unknown };
		}
		const proposal = this.#deps.store.create({
			requestedBy: requester,
			title: request.title,
			durationMinutes: request.durationMinutes,
			attendees,
			candidates,
		});
		return { proposal, candidates, unknown };
	}

	/**
	 * Carries out a press of a meeting card's button by `user`. Only the requester may press. 「やめる」 cancels the
	 * proposal. A candidate is checked again against everyone's free/busy: if it was taken, the candidates still free
	 * are kept and the rest dropped; if not, it is added to the requester's calendar, inviting the attendees who
	 * linked Google at their linked address.
	 */
	async press(
		payload: MeetingActionPayload,
		user: ChatUser,
	): Promise<MeetingOutcome> {
		const words = meetingWords(this.#deps.locale());
		const proposal = this.#deps.store.get(payload.proposalId);
		if (proposal === null) {
			return { kind: "rejected", reason: words.unknownProposal };
		}
		if (
			proposal.requestedBy.platform !== user.platform ||
			proposal.requestedBy.userId !== user.userId
		) {
			return {
				kind: "rejected",
				reason: words.notRequester(mention(proposal.requestedBy)),
			};
		}
		if (this.#pressing.has(proposal.id)) {
			return { kind: "rejected", reason: words.pressing };
		}
		if (proposal.status !== "proposed") {
			return { kind: "closed", proposal, notes: {} };
		}
		this.#pressing.add(proposal.id);
		try {
			return payload.kind === "abort"
				? this.#cancel(proposal)
				: await this.#pick(proposal, payload.start);
		} finally {
			this.#pressing.delete(proposal.id);
		}
	}

	#cancel(proposal: MeetingProposal): MeetingOutcome {
		const cancelled = this.#deps.store.cancel(proposal.id);
		return cancelled === null
			? this.#closed(proposal.id)
			: { kind: "cancelled", proposal: cancelled, notes: {} };
	}

	async #pick(
		proposal: MeetingProposal,
		start: number,
	): Promise<MeetingOutcome> {
		const locale = this.#deps.locale();
		const words = meetingWords(locale);
		const chosen = proposal.candidates.find(
			(candidate) => candidate.start === start,
		);
		if (chosen === undefined) {
			return { kind: "rejected", reason: words.staleSlot };
		}
		const { candidates, requestedBy, attendees } = proposal;
		const { busy, unknown } = await this.#readBusy(
			[requestedBy, ...attendees],
			{
				from: Math.min(...candidates.map((candidate) => candidate.start)),
				to: Math.max(...candidates.map((candidate) => candidate.end)),
			},
		);
		const now = this.#now();
		const stillFree = (slot: MeetingSlot) =>
			slot.start >= now && !overlapsAny(slot, busy);
		const notes = { unknown: unknown.map((entry) => entry.user) };
		if (!stillFree(chosen)) {
			const remaining = candidates.filter(
				(candidate) => candidate !== chosen && stillFree(candidate),
			);
			const replaced = this.#deps.store.replaceCandidates(
				proposal.id,
				remaining,
			);
			return replaced === null
				? this.#closed(proposal.id)
				: {
						kind: "taken",
						proposal: replaced,
						notes: {
							...notes,
							notice: words.slotTaken(formatSlot(chosen, locale)),
						},
					};
		}
		const { emails, uninvited } = await this.#addresses(attendees);
		let added: AddedCalendarEvent | null;
		try {
			added = await this.#deps.events.addEvent(requestedBy, {
				title: proposal.title,
				start: chosen.start,
				end: chosen.end,
				attendees: emails,
			});
		} catch (error) {
			console.error(
				`adding the event of meeting proposal ${proposal.id} failed`,
				error,
			);
			return { kind: "rejected", reason: words.calendarFailed };
		}
		if (added === null) {
			return { kind: "rejected", reason: words.calendarUnavailable };
		}
		const scheduled = this.#deps.store.schedule(proposal.id, chosen, {
			id: added.id,
			url: added.htmlLink ?? null,
		});
		if (scheduled === null) {
			// Only another desk over the same thread could have moved it; the event stays, as the invitations went out.
			console.error(
				`meeting proposal ${proposal.id} was no longer proposed once event ${added.id} was added`,
			);
			return this.#closed(proposal.id);
		}
		return { kind: "scheduled", proposal: scheduled, notes: { uninvited } };
	}

	#closed(proposalId: number): MeetingOutcome {
		const current = this.#deps.store.get(proposalId);
		return current === null
			? {
					kind: "rejected",
					reason: meetingWords(this.#deps.locale()).unknownProposal,
				}
			: { kind: "closed", proposal: current, notes: {} };
	}

	/** Reads everyone's busy intervals over `range` together; who cannot be read is returned in `unknown`. */
	async #readBusy(
		users: readonly ChatUser[],
		range: MeetingRange,
	): Promise<{ busy: BusyInterval[]; unknown: UnknownAvailability[] }> {
		const read = await Promise.all(
			users.map(async (user) => {
				try {
					return {
						user,
						busy: await this.#deps.calendar.busyIntervals(user, range),
					};
				} catch (error) {
					console.error(
						`reading the free/busy of ${user.platform}:${user.userId} for a meeting failed`,
						error,
					);
					return { user, busy: undefined };
				}
			}),
		);
		const busy: BusyInterval[] = [];
		const unknown: UnknownAvailability[] = [];
		for (const entry of read) {
			if (entry.busy === undefined) {
				unknown.push({ user: entry.user, reason: "failed" });
			} else if (entry.busy === null) {
				unknown.push({ user: entry.user, reason: "not_linked" });
			} else {
				busy.push(...entry.busy);
			}
		}
		return { busy, unknown };
	}

	/** Looks up the attendees' linked addresses; who has none, or whose link cannot be read, is `uninvited`. */
	async #addresses(
		attendees: readonly ChatUser[],
	): Promise<{ emails: string[]; uninvited: ChatUser[] }> {
		const found = await Promise.all(
			attendees.map(async (user) => {
				try {
					const link = await this.#deps.links.find(user);
					return { user, email: link?.googleEmail };
				} catch (error) {
					console.error(
						`reading the Google link of ${user.platform}:${user.userId} for an invitation failed`,
						error,
					);
					return { user, email: undefined };
				}
			}),
		);
		const emails: string[] = [];
		const uninvited: ChatUser[] = [];
		for (const { user, email } of found) {
			if (email === undefined || email === "") {
				uninvited.push(user);
			} else if (!emails.includes(email)) {
				emails.push(email);
			}
		}
		return { emails, uninvited };
	}
}

/** `attendees` without `requester` and without repeats, in the order given. */
export function othersThan(
	requester: ChatUser,
	attendees: readonly ChatUser[],
): ChatUser[] {
	const seen = new Set([`${requester.platform}:${requester.userId}`]);
	const others: ChatUser[] = [];
	for (const user of attendees) {
		const key = `${user.platform}:${user.userId}`;
		if (!seen.has(key)) {
			seen.add(key);
			others.push({ platform: user.platform, userId: user.userId });
		}
	}
	return others;
}
