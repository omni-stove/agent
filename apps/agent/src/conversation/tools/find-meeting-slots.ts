import type { Locale } from "../../i18n/locale";
import type { MeetingPost } from "../../meetings/card";
import type { MeetingDesk, UnknownAvailability } from "../../meetings/desk";
import { meetingWords } from "../../meetings/messages";
import {
	businessDaysFrom,
	DEFAULT_BUSINESS_DAYS,
	defaultMeetingRange,
	formatJstDate,
	formatJstDateTime,
	jstDayStart,
	type MeetingRange,
	parseJstDate,
} from "../../meetings/slots";
import { mention } from "../../questions/card";
import type { ChatUser, ConversationTool } from "../../types";
import { isPlatformId, mentionedUserId } from "../../users/registry";
import { ToolError } from "../errors";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TITLE_LENGTH = 200;
export const MIN_DURATION_MINUTES = 15;
// A meeting has to fit in one day's 10:00–19:00.
export const MAX_DURATION_MINUTES = 540;
// Each attendee costs one free/busy call when the slots are found and again when one is picked.
export const MAX_ATTENDEES = 20;
// Bounds the free/busy range Google is asked for.
export const MAX_RANGE_DAYS = 31;

/** The input of `find_meeting_slots`, as the model sends it. */
export interface FindMeetingSlotsInput {
	title: string;
	duration_minutes: number;
	/** The users mentioned in the posts, other than the requester. */
	attendee_user_ids?: string[];
	/** `YYYY-MM-DD` in JST, inclusive. */
	date_from?: string;
	date_to?: string;
	/** `true` only when the requester asked for meeting minutes. */
	minutes_doc?: boolean;
}

/** An attendee whose availability the candidates do not take into account, as the model is told. */
export interface UnknownAttendee {
	user_id: string;
	/** How to name them in the thread (a mention). */
	name: string;
	reason: UnknownAvailability["reason"];
}

/**
 * What `find_meeting_slots` returns to the model.
 *
 * - `proposed`: the candidates (JST, earliest first) are on a card in `posts`, which the conversation posts and
 *   keeps from the model.
 * - `no_slots`: no slot has everyone free; `reply` says so and nothing was recorded.
 *
 * Both name, in `unknown_availability`, who the candidates could not take into account.
 */
export type FindMeetingSlotsOutput =
	| {
			status: "proposed";
			proposal_id: number;
			period: { from: string; to: string };
			candidates: { start: string; end: string }[];
			unknown_availability: UnknownAttendee[];
			posts: MeetingPost[];
	  }
	| {
			status: "no_slots";
			period: { from: string; to: string };
			unknown_availability: UnknownAttendee[];
			reply: string;
	  };

/**
 * Builds the conversation tool `find_meeting_slots`, with which a user has the agent find times when they and the
 * users they mention are all free (weekdays 10:00–19:00 JST, holidays left out, on a 30-minute step), and post them
 * as a card whose buttons the requester presses to add the meeting to their Google Calendar with invitations and a
 * Google Meet link, and, when `minutes_doc` is set, a minutes document in their Drive (`MeetingDesk`,
 * `handleMeetingAction`).
 *
 * @param deps `desk` is the thread's one `MeetingDesk`; `now` defaults to `Date.now`.
 */
export function findMeetingSlotsTool(deps: {
	desk: MeetingDesk;
	now?: () => number;
}): ConversationTool<FindMeetingSlotsInput, FindMeetingSlotsOutput> {
	const now = deps.now ?? Date.now;
	return {
		name: "find_meeting_slots",
		description: [
			"Find times when the user and the people they mention are all free, from their Google Calendars,",
			"and post a card of the options; the user picks one there, which adds the meeting with a Google Meet link to their calendar and invites the others.",
			"The card shows the options and who could not be checked, so do not list them again.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				title: {
					type: "string",
					description: "The meeting's title for the calendar.",
				},
				duration_minutes: {
					type: "integer",
					minimum: MIN_DURATION_MINUTES,
					maximum: MAX_DURATION_MINUTES,
				},
				attendee_user_ids: {
					type: "array",
					items: { type: "string" },
					description:
						"The chat user IDs of the people mentioned to meet, not the user themself.",
				},
				date_from: {
					type: "string",
					description: `YYYY-MM-DD (JST). Omit both dates for the next ${DEFAULT_BUSINESS_DAYS} business days.`,
				},
				date_to: {
					type: "string",
					description: "YYYY-MM-DD (JST), inclusive.",
				},
				minutes_doc: {
					type: "boolean",
					description:
						"true only when the user asked for meeting minutes (議事録): a Google Doc for them is then created in the user's Drive and linked from the event. Omit otherwise.",
				},
			},
			required: ["title", "duration_minutes"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const words = meetingWords(locale);
			const title = requireTitle(input.title, locale);
			const durationMinutes = input.duration_minutes;
			if (
				!Number.isInteger(durationMinutes) ||
				durationMinutes < MIN_DURATION_MINUTES ||
				durationMinutes > MAX_DURATION_MINUTES
			) {
				throw new ToolError(
					words.durationInvalid(MIN_DURATION_MINUTES, MAX_DURATION_MINUTES),
				);
			}
			const attendees = requireAttendees(user, input.attendee_user_ids, locale);
			const at = now();
			const range = requireRange(input, at, locale);
			const result = await deps.desk.propose(user, {
				title,
				durationMinutes,
				attendees,
				// Google is not asked about the part of today that has passed.
				range: { from: Math.max(range.from, at), to: range.to },
				// Only a literal true counts, so that a string the model sends does not create documents no one asked for.
				minutesDoc: input.minutes_doc === true,
			});
			const period = {
				from: formatJstDate(range.from),
				to: formatJstDate(range.to - 1),
			};
			const unknown = result.unknown.map(
				(entry): UnknownAttendee => ({
					user_id: entry.user.userId,
					name: mention(entry.user),
					reason: entry.reason,
				}),
			);
			if (result.proposal === null) {
				return {
					status: "no_slots",
					period,
					unknown_availability: unknown,
					reply: words.noSlots(period.from, period.to),
				};
			}
			return {
				status: "proposed",
				proposal_id: result.proposal.id,
				period,
				candidates: result.candidates.map((slot) => ({
					start: formatJstDateTime(slot.start),
					end: formatJstDateTime(slot.end),
				})),
				unknown_availability: unknown,
				posts: [
					{
						kind: "meeting",
						proposal: result.proposal,
						notes: { unknown: result.unknown.map((entry) => entry.user) },
					},
				],
			};
		},
	};
}

function requireTitle(value: unknown, locale: Locale): string {
	const words = meetingWords(locale);
	const title = typeof value === "string" ? value.trim() : "";
	if (title === "") {
		throw new ToolError(words.titleEmpty);
	}
	if (title.length > MAX_TITLE_LENGTH) {
		throw new ToolError(words.titleTooLong(MAX_TITLE_LENGTH));
	}
	return title;
}

function requireAttendees(
	requester: ChatUser,
	value: unknown,
	locale: Locale,
): ChatUser[] {
	const words = meetingWords(locale);
	if (value === undefined) {
		return [];
	}
	if (!Array.isArray(value)) {
		throw new ToolError(words.attendeeInvalid(JSON.stringify(value)));
	}
	const seen = new Set([requester.userId]);
	const attendees: ChatUser[] = [];
	for (const raw of value) {
		const userId = mentionedUserId(requester.platform, raw);
		if (!isPlatformId(userId)) {
			throw new ToolError(words.attendeeInvalid(JSON.stringify(raw)));
		}
		if (!seen.has(userId)) {
			seen.add(userId);
			attendees.push({ platform: requester.platform, userId });
		}
	}
	if (attendees.length > MAX_ATTENDEES) {
		throw new ToolError(words.tooManyAttendees(MAX_ATTENDEES));
	}
	return attendees;
}

function requireDate(value: unknown, locale: Locale): number | null {
	const blank = typeof value === "string" && value.trim() === "";
	if (value === undefined || blank) {
		return null;
	}
	const day = typeof value === "string" ? parseJstDate(value) : null;
	if (day === null) {
		throw new ToolError(
			meetingWords(locale).dateInvalid(JSON.stringify(value)),
		);
	}
	return day;
}

function requireRange(
	input: FindMeetingSlotsInput,
	now: number,
	locale: Locale,
): MeetingRange {
	const words = meetingWords(locale);
	const from = requireDate(input.date_from, locale);
	const to = requireDate(input.date_to, locale);
	let range: MeetingRange;
	if (from === null && to === null) {
		range = defaultMeetingRange(now);
	} else if (to === null) {
		range = businessDaysFrom(from ?? now, DEFAULT_BUSINESS_DAYS);
	} else {
		range = { from: from ?? jstDayStart(now), to: to + DAY_MS };
	}
	if (range.to <= range.from) {
		throw new ToolError(
			words.rangeReversed(formatJstDate(range.from), formatJstDate(to ?? 0)),
		);
	}
	if (range.to <= now) {
		throw new ToolError(words.rangeInPast(formatJstDate(range.to - 1)));
	}
	const span = range.to - Math.max(range.from, jstDayStart(now));
	if (span > MAX_RANGE_DAYS * DAY_MS) {
		throw new ToolError(words.rangeTooLong(MAX_RANGE_DAYS));
	}
	return range;
}
