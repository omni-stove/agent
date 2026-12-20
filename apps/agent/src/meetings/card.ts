import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Divider,
} from "chat";
import type { Locale } from "../i18n/locale";
import type { TimeZone } from "../i18n/time-zone";
import { mention } from "../questions/card";
import type { ChatUser } from "../types";
import { type MeetingWords, meetingWords } from "./messages";
import { type MeetingSlot, slotParts } from "./slots";
import type { MeetingProposal } from "./store";

type CardPart =
	| ReturnType<typeof CardText>
	| ReturnType<typeof Actions>
	| ReturnType<typeof Divider>;

/**
 * Every action ID on a meeting card starts with this, so the action handler can tell its buttons apart from the
 * other cards' (`booking:`, `question:`, …).
 */
export const MEETING_ACTION_PREFIX = "meeting:";

/**
 * What a meeting card's button asks for, carried in the button's value as JSON: `pick` the candidate starting at
 * `start` (Unix epoch milliseconds) of proposal `proposalId`, or `abort` it (「やめる」).
 */
export type MeetingActionPayload =
	| { kind: "pick"; proposalId: number; start: number }
	| { kind: "abort"; proposalId: number };

/**
 * What a meeting card shows besides its proposal, which the table does not keep: the attendees whose
 * availability is not known (while proposed), those who could not be invited and whether the minutes document
 * asked for could not be prepared (once scheduled), and why the card was drawn again.
 */
export interface MeetingCardNotes {
	unknown?: readonly ChatUser[];
	uninvited?: readonly ChatUser[];
	minutesFailed?: boolean;
	notice?: string;
}

/**
 * A meeting proposal's card to post to the thread, as `calendar`'s `find_slots` returns it in `posts`. Build the card
 * with {@link meetingCard}, and remember the posted message as the proposal's card (`MeetingStore.rememberCard`).
 */
export interface MeetingPost {
	kind: "meeting";
	proposal: MeetingProposal;
	notes: MeetingCardNotes;
}

/**
 * Builds the card of a meeting proposal, and the card that replaces it as the proposal moves on.
 *
 * Every card shows the title, the length and who attends. While proposed, one button per candidate and
 * 「やめる」, which only the requester may press, who the candidates could not take into account, and that a minutes
 * document will be created if one was asked for; once scheduled, the slot, the links to the event, its Google Meet
 * and its minutes document, who was not invited and whether the minutes document could not be prepared; once
 * cancelled, that the requester stopped it.
 *
 * Button action IDs start with {@link MEETING_ACTION_PREFIX}; the value is a {@link MeetingActionPayload} (read
 * it with {@link parseMeetingAction}).
 *
 * @param locale The thread's language, which the card's words are in.
 * @feature calendar
 */
export function meetingCard(
	proposal: MeetingProposal,
	locale: Locale,
	notes: MeetingCardNotes = {},
): CardElement {
	const words = meetingWords(locale);
	const children: CardPart[] = [];
	if (notes.notice !== undefined && proposal.status === "proposed") {
		children.push(CardText(notes.notice));
	}
	children.push(
		CardText(
			[
				words.titleLine(proposal.title),
				words.durationLine(proposal.durationMinutes),
				words.attendeesLine(
					[proposal.requestedBy, ...proposal.attendees].map(mention).join(" "),
				),
			].join("\n"),
		),
		Divider(),
		...statusParts(proposal, words, notes),
	);
	// Card() is typed as the general ChatElement, but what it builds is always a card.
	return Card({
		title: words.titles[proposal.status],
		children,
	}) as CardElement;
}

/** Formats `slot` as the card and the replies show it, e.g. 「12/10（木）10:00〜10:30」 (in `zone`). */
export function formatSlot(
	slot: MeetingSlot,
	locale: Locale,
	zone: TimeZone,
): string {
	return meetingWords(locale).slot(slotParts(slot, zone));
}

/**
 * Reads the payload of a meeting card's button.
 *
 * @param actionId The pressed button's action ID.
 * @param value The pressed button's value.
 * @returns The payload, or `null` if the action is not a meeting card's button or its value is malformed (a card
 *   from an older version, or a forged request).
 */
export function parseMeetingAction(
	actionId: string,
	value: string | undefined,
): MeetingActionPayload | null {
	if (!actionId.startsWith(MEETING_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) {
		return null;
	}
	const { kind, proposalId, start } = parsed as Record<string, unknown>;
	if (
		typeof proposalId !== "number" ||
		!Number.isSafeInteger(proposalId) ||
		proposalId <= 0
	) {
		return null;
	}
	if (kind === "abort") {
		return { kind, proposalId };
	}
	if (kind === "pick" && typeof start === "number" && Number.isFinite(start)) {
		return { kind, proposalId, start };
	}
	return null;
}

function statusParts(
	proposal: MeetingProposal,
	words: MeetingWords,
	notes: MeetingCardNotes,
): CardPart[] {
	const requester = mention(proposal.requestedBy);
	switch (proposal.status) {
		case "proposed": {
			const parts: CardPart[] = [];
			const unknown = notes.unknown ?? [];
			if (unknown.length > 0) {
				parts.push(CardText(words.unknownLine(unknown.map(mention).join(" "))));
			}
			if (proposal.minutesDoc) {
				parts.push(CardText(words.minutesPlanned));
			}
			if (proposal.candidates.length === 0) {
				parts.push(CardText(words.noCandidatesLeft));
			} else {
				parts.push(
					CardText(words.chooseSlot),
					// The candidates and 「やめる」 are kept in separate rows: Discord takes at most five buttons in one.
					Actions(
						proposal.candidates.map((candidate, index) =>
							button(
								`pick:${index}`,
								words.slot(slotParts(candidate, proposal.timeZone)),
								{
									kind: "pick",
									proposalId: proposal.id,
									start: candidate.start,
								},
								"primary",
							),
						),
					),
				);
			}
			parts.push(
				Actions([
					button("abort", words.abortButton, {
						kind: "abort",
						proposalId: proposal.id,
					}),
				]),
				CardText(words.onlyRequesterPresses(requester)),
			);
			return parts;
		}
		case "scheduled": {
			const lines: string[] = [];
			if (proposal.scheduledSlot !== null) {
				lines.push(
					words.scheduledLine(
						words.slot(slotParts(proposal.scheduledSlot, proposal.timeZone)),
					),
				);
			}
			lines.push(
				proposal.calendarUrl === null
					? words.noEventLink
					: words.eventLink(proposal.calendarUrl),
			);
			if (proposal.meetUrl !== null) {
				lines.push(words.meetLink(proposal.meetUrl));
			}
			if (proposal.minutesUrl !== null) {
				lines.push(words.minutesLink(proposal.minutesUrl));
			}
			const uninvited = notes.uninvited ?? [];
			if (uninvited.length > 0) {
				lines.push(words.uninvitedLine(uninvited.map(mention).join(" ")));
			}
			if (notes.minutesFailed === true) {
				lines.push(words.minutesFailed);
			}
			return [CardText(lines.join("\n"))];
		}
		case "cancelled":
			return [CardText(words.cancelled(requester))];
	}
}

function button(
	id: string,
	label: string,
	payload: MeetingActionPayload,
	style?: "primary",
) {
	return Button({
		id: `${MEETING_ACTION_PREFIX}${id}`,
		label,
		value: JSON.stringify(payload),
		...(style === undefined ? {} : { style }),
	});
}
