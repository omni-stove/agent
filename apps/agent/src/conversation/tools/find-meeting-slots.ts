import type { Locale } from "../../i18n/locale";
import {
	addDays,
	dayStart,
	formatDateTime,
	formatDay,
	parseDay,
	type TimeZone,
} from "../../i18n/time-zone";
import type { MeetingPost } from "../../meetings/card";
import type { MeetingDesk, UnknownAvailability } from "../../meetings/desk";
import { meetingWords } from "../../meetings/messages";
import {
	businessDaysFrom,
	DEFAULT_BUSINESS_DAYS,
	defaultMeetingRange,
	type MeetingRange,
} from "../../meetings/slots";
import { mention } from "../../questions/card";
import type { ChatUser, ToolContext } from "../../types";
import { isPlatformId, mentionedUserId } from "../../users/registry";
import { ToolError } from "../errors";

const MAX_TITLE_LENGTH = 200;
export const MIN_DURATION_MINUTES = 15;
// A meeting has to fit in one day's 10:00–19:00.
export const MAX_DURATION_MINUTES = 540;
// Each attendee costs one free/busy call when the slots are found and again when one is picked.
export const MAX_ATTENDEES = 20;
// Bounds the free/busy range Google is asked for.
export const MAX_RANGE_DAYS = 31;

/**
 * The input of the `calendar` tool's `find_slots`, as the model sends it. `title` and `duration_minutes` are needed
 * though optional here, as the tool's schema requires only `operation`; {@link findMeetingSlots} refuses a call
 * without them.
 */
export interface FindMeetingSlotsInput {
	title?: string;
	duration_minutes?: number;
	/** The users mentioned in the posts, other than the requester. */
	attendee_user_ids?: string[];
	/** `YYYY-MM-DD` in the user's time zone, inclusive. */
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
 * What the `calendar` tool's `find_slots` returns to the model.
 *
 * - `proposed`: the candidates (earliest first) are on a card in `posts`, which the conversation posts and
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

/** What {@link findMeetingSlots} needs. */
export interface FindMeetingSlotsDeps {
	/** The thread's one `MeetingDesk`. */
	desk: MeetingDesk;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Finds times when the requester and the users they mention are all free (weekdays 10:00–19:00 in the requester's time zone, Japanese holidays left
 * out, on a 30-minute step), and proposes them as a card whose buttons the requester presses to add the meeting to
 * their Google Calendar with invitations and a Google Meet link, and, when `minutes_doc` is set, a minutes document
 * in their Drive (`MeetingDesk`, `handleMeetingAction`). The `find_slots` operation of the `calendar` tool runs it.
 *
 * @returns The candidates with the card in `posts`, or `no_slots` with the reply when none has everyone free.
 * @throws {ToolError} When the title is empty or too long, the duration is not a whole number of minutes between
 *   {@link MIN_DURATION_MINUTES} and {@link MAX_DURATION_MINUTES}, an attendee cannot be read or there are more than
 *   {@link MAX_ATTENDEES}, or the period cannot be read, is reversed, past or longer than {@link MAX_RANGE_DAYS} days.
 * @feature calendar
 */
export async function findMeetingSlots(
	deps: FindMeetingSlotsDeps,
	input: FindMeetingSlotsInput,
	context: Pick<ToolContext, "user" | "locale" | "timeZone">,
): Promise<FindMeetingSlotsOutput> {
	const { locale, timeZone, user } = context;
	const words = meetingWords(locale);
	const title = requireTitle(input.title, locale);
	const durationMinutes = input.duration_minutes;
	if (
		durationMinutes === undefined ||
		!Number.isInteger(durationMinutes) ||
		durationMinutes < MIN_DURATION_MINUTES ||
		durationMinutes > MAX_DURATION_MINUTES
	) {
		throw new ToolError(
			words.durationInvalid(MIN_DURATION_MINUTES, MAX_DURATION_MINUTES),
		);
	}
	const attendees = requireAttendees(user, input.attendee_user_ids, locale);
	const at = (deps.now ?? Date.now)();
	const range = requireRange(input, at, locale, timeZone);
	const result = await deps.desk.propose(user, {
		title,
		durationMinutes,
		attendees,
		// Google is not asked about the part of today that has passed.
		range: { from: Math.max(range.from, at), to: range.to },
		// Only a literal true counts, so that a string the model sends does not create documents no one asked for.
		minutesDoc: input.minutes_doc === true,
		timeZone,
	});
	const period = {
		from: formatDay(range.from, timeZone),
		to: formatDay(range.to - 1, timeZone),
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
			start: formatDateTime(slot.start, timeZone),
			end: formatDateTime(slot.end, timeZone),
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

function requireDate(
	value: unknown,
	locale: Locale,
	zone: TimeZone,
): number | null {
	const blank = typeof value === "string" && value.trim() === "";
	if (value === undefined || blank) {
		return null;
	}
	const day = typeof value === "string" ? parseDay(value, zone) : null;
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
	zone: TimeZone,
): MeetingRange {
	const words = meetingWords(locale);
	const from = requireDate(input.date_from, locale, zone);
	const to = requireDate(input.date_to, locale, zone);
	let range: MeetingRange;
	if (from === null && to === null) {
		range = defaultMeetingRange(now, zone);
	} else if (to === null) {
		range = businessDaysFrom(from ?? now, DEFAULT_BUSINESS_DAYS, zone);
	} else {
		range = { from: from ?? dayStart(now, zone), to: addDays(to, 1, zone) };
	}
	if (range.to <= range.from) {
		throw new ToolError(
			words.rangeReversed(
				formatDay(range.from, zone),
				formatDay(to ?? 0, zone),
			),
		);
	}
	if (range.to <= now) {
		throw new ToolError(words.rangeInPast(formatDay(range.to - 1, zone)));
	}
	const first = Math.max(range.from, dayStart(now, zone));
	if (range.to > addDays(first, MAX_RANGE_DAYS, zone)) {
		throw new ToolError(words.rangeTooLong(MAX_RANGE_DAYS));
	}
	return range;
}
