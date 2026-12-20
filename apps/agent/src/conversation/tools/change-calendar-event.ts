import type { NewCalendarChange } from "../../calendar-changes/desk";
import { calendarChangeWords } from "../../calendar-changes/messages";
import type {
	CalendarChangeOperation,
	CalendarEventChanges,
} from "../../calendar-changes/store";
import type { EventResponse } from "../../google/calendar-events";
import type { Locale } from "../../i18n/locale";
import type { TimeZone } from "../../i18n/time-zone";
import type { ToolContext } from "../../types";
import { ToolError } from "../errors";
import {
	type CalendarChangeProposer,
	type CalendarChangeToolOutput,
	calendarIdOf,
	isBlank,
	MAX_DESCRIPTION_LENGTH,
	MAX_LOCATION_LENGTH,
	optionalText,
	proposeChange,
	requireEventRef,
	requireEventTime,
	requireTitle,
	startsInPast,
} from "./calendar-change-input";

/** The operations of the `calendar` tool that {@link changeCalendarEvent} runs. */
export const CHANGE_OPERATIONS: readonly CalendarChangeOperation[] = [
	"create",
	"update",
	"delete",
	"respond",
];

/** The answers `respond` takes. */
export const RESPONSES: readonly EventResponse[] = [
	"accepted",
	"declined",
	"tentative",
];

/**
 * The input of the `calendar` tool's `create`, `update`, `delete` and `respond`, as the model sends it. Which fields
 * are read depends on the operation: `create` reads `title`, `start` and the optional `end`, `location`,
 * `description`; `update` reads `event_id` and the fields it changes (a field left out is kept); `delete` reads
 * `event_id`; `respond` reads `event_id` and `response`. `calendar_id` is read by all, the primary calendar when
 * absent.
 */
export interface ChangeCalendarEventInput {
	/** The `id` of the event as the `calendar` tool's `list` returned it; for all but `create`. */
	event_id?: string;
	calendar_id?: string;
	title?: string;
	/** `YYYY-MM-DDTHH:mm` or `YYYY-MM-DD` in the user's time zone. On `update`, both or neither of `start` and `end`. */
	start?: string;
	/** Of the same kind as `start`; an all-day one is the last day, inclusive. */
	end?: string;
	/** On `update`, an empty string clears it. */
	location?: string;
	description?: string;
	/** For `respond`. */
	response?: EventResponse;
}

/** What {@link changeCalendarEvent} needs. */
export interface ChangeCalendarEventDeps {
	/** The thread's one `CalendarChangeDesk`. */
	desk: CalendarChangeProposer;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Proposes adding an event to the requester's own Google Calendar, changing or deleting one they organize, or
 * answering an invitation someone else sent them (`operation` `create`, `update`, `delete` or `respond`). The
 * `calendar` tool's operation of the same name runs it, having checked `operation` is one of these.
 *
 * Nothing is written here: the change is recorded as a proposal (`CalendarChangeDesk.propose`) and its card returned
 * in `posts`, on which the requester presses 「実行する」 to make it (`handleCalendarChangeAction`). For all but `create`
 * the desk reads the event first, so the card shows it as it stands; an `update` or `delete` of an event someone else
 * organizes is refused with the guidance to decline it instead, and a `respond` to one the requester organizes or is
 * not invited to is refused. A new event starting before now is refused.
 *
 * @returns The output carrying the card in `posts`, which the conversation posts and keeps from the model.
 * @throws {ToolError} When the input cannot be read for its operation, or the desk refused it (`proposeChange`).
 * @feature calendar
 */
export async function changeCalendarEvent(
	deps: ChangeCalendarEventDeps,
	operation: CalendarChangeOperation,
	input: ChangeCalendarEventInput,
	context: Pick<ToolContext, "user" | "locale" | "timeZone">,
): Promise<CalendarChangeToolOutput> {
	const { locale, timeZone, user } = context;
	let change: NewCalendarChange;
	switch (operation) {
		case "create":
			change = createChange(input, locale, timeZone, (deps.now ?? Date.now)());
			break;
		case "update":
			change = updateChange(input, locale, timeZone);
			break;
		case "delete":
			change = {
				operation: "delete",
				...requireEventRef(input, locale),
			};
			break;
		case "respond":
			change = respondChange(input, locale);
			break;
	}
	return proposeChange(deps.desk, user, change, locale, timeZone);
}

function createChange(
	input: ChangeCalendarEventInput,
	locale: Locale,
	zone: TimeZone,
	now: number,
): NewCalendarChange {
	const title = requireTitle(input.title, locale);
	const time = requireEventTime(input.start, input.end, locale, zone);
	if (startsInPast(time, now, zone)) {
		throw new ToolError(
			calendarChangeWords(locale).timeInPast(String(input.start).trim()),
		);
	}
	const location = optionalText(
		input.location,
		"location",
		MAX_LOCATION_LENGTH,
		locale,
	);
	const description = optionalText(
		input.description,
		"description",
		MAX_DESCRIPTION_LENGTH,
		locale,
	);
	return {
		operation: "create",
		calendarId: calendarIdOf(input.calendar_id),
		event: {
			title,
			time,
			...(location === undefined || location === "" ? {} : { location }),
			...(description === undefined || description === ""
				? {}
				: { description }),
		},
	};
}

function updateChange(
	input: ChangeCalendarEventInput,
	locale: Locale,
	zone: TimeZone,
): NewCalendarChange {
	const words = calendarChangeWords(locale);
	const ref = requireEventRef(input, locale);
	const changes: CalendarEventChanges = {};
	if (!isBlank(input.title)) {
		changes.title = requireTitle(input.title, locale);
	}
	if (isBlank(input.start) !== isBlank(input.end)) {
		throw new ToolError(words.timeIncomplete);
	}
	if (!isBlank(input.start)) {
		changes.time = requireEventTime(input.start, input.end, locale, zone);
	}
	const location = optionalText(
		input.location,
		"location",
		MAX_LOCATION_LENGTH,
		locale,
	);
	if (location !== undefined) {
		changes.location = location;
	}
	const description = optionalText(
		input.description,
		"description",
		MAX_DESCRIPTION_LENGTH,
		locale,
	);
	if (description !== undefined) {
		changes.description = description;
	}
	if (Object.keys(changes).length === 0) {
		throw new ToolError(words.nothingToChange);
	}
	return { operation: "update", ...ref, changes };
}

function respondChange(
	input: ChangeCalendarEventInput,
	locale: Locale,
): NewCalendarChange {
	const ref = requireEventRef(input, locale);
	const response = RESPONSES.find((value) => value === input.response);
	if (response === undefined) {
		throw new ToolError(
			calendarChangeWords(locale).responseInvalid(
				String(JSON.stringify(input.response)),
			),
		);
	}
	return { operation: "respond", ...ref, response };
}
