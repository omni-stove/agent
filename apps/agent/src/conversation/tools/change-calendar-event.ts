import type { NewCalendarChange } from "../../calendar-changes/desk";
import { calendarChangeWords } from "../../calendar-changes/messages";
import type {
	CalendarChangeOperation,
	CalendarEventChanges,
} from "../../calendar-changes/store";
import type { EventResponse } from "../../google/calendar-events";
import type { Locale } from "../../i18n/locale";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import {
	type CalendarChangeProposer,
	type CalendarChangeToolOutput,
	calendarIdOf,
	DEFAULT_EVENT_MINUTES,
	isBlank,
	MAX_DESCRIPTION_LENGTH,
	MAX_LOCATION_LENGTH,
	optionalText,
	proposeChange,
	requireEventRef,
	requireEventTime,
	requireTitle,
	startsInPast,
	TIME_DESCRIPTION,
} from "./calendar-change-input";

const OPERATIONS: readonly CalendarChangeOperation[] = [
	"create",
	"update",
	"delete",
	"respond",
];

const RESPONSES: readonly EventResponse[] = [
	"accepted",
	"declined",
	"tentative",
];

/**
 * The input of `change_calendar_event`, as the model sends it. Which fields are read depends on `operation`: `create`
 * reads `title`, `start` and the optional `end`, `location`, `description`; `update` reads `event_id` and the fields
 * it changes (a field left out is kept); `delete` reads `event_id`; `respond` reads `event_id` and `response`.
 * `calendar_id` is read by all, the primary calendar when absent.
 */
export interface ChangeCalendarEventInput {
	operation: CalendarChangeOperation;
	/** The `id` of the event as `list_calendar_events` returned it; for all but `create`. */
	event_id?: string;
	calendar_id?: string;
	title?: string;
	/** `YYYY-MM-DDTHH:mm` or `YYYY-MM-DD` in JST. On `update`, both or neither of `start` and `end`. */
	start?: string;
	/** Of the same kind as `start`; an all-day one is the last day, inclusive. */
	end?: string;
	/** On `update`, an empty string clears it. */
	location?: string;
	description?: string;
	/** For `respond`. */
	response?: EventResponse;
}

/**
 * Builds the conversation tool `change_calendar_event`, with which a user has the agent add an event to their own
 * Google Calendar, change or delete one they organize, or answer an invitation someone else sent them (`operation`
 * `create`, `update`, `delete` or `respond`). Nothing is written by the tool: it records the change as a proposal
 * (`CalendarChangeDesk.propose`) and returns its card in `posts`, on which the requester presses 「実行する」 to make
 * it (`handleCalendarChangeAction`). For all but `create` the desk reads the event first, so the card shows it as it
 * stands; an `update` or `delete` of an event someone else organizes is refused with the guidance to decline it
 * instead, and a `respond` to one the requester organizes or is not invited to is refused. A new event starting
 * before now is refused.
 *
 * @param deps `desk` is the thread's one `CalendarChangeDesk`; `now` (Unix epoch milliseconds) defaults to `Date.now`.
 * @returns A tool whose output carries the card in `posts`, which the conversation posts and keeps from the model.
 * @throws {ToolError} From `run`, when the input cannot be read for its operation, or the desk refused it
 *   (`proposeChange`).
 */
export function changeCalendarEventTool(deps: {
	desk: CalendarChangeProposer;
	now?: () => number;
}): ConversationTool<ChangeCalendarEventInput, CalendarChangeToolOutput> {
	const now = deps.now ?? Date.now;
	return {
		name: "change_calendar_event",
		description: [
			"Add, change or delete an event in the user's own Google Calendar, or answer an invitation, after the user confirms on a card this posts; nothing is written before that.",
			"create adds an event to the user's calendar and invites no one (to find a time several people are free and invite them, use find_meeting_slots instead).",
			"update, delete and respond name an existing event by the id and calendar_id list_calendar_events returned: call it first, in an earlier response, to find them.",
			"update and delete work only on an event the user organizes, and its guests are notified.",
			"For an event someone else organizes, the user can only answer it: use respond, with declined when they will not attend.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"create: add a new event; update: change one the user organizes; delete: delete one the user organizes; respond: answer an invitation from someone else.",
				},
				event_id: {
					type: "string",
					description:
						"For update, delete and respond: the event's id from list_calendar_events.",
				},
				calendar_id: {
					type: "string",
					description:
						"As list_calendar_events returned it. Omit for the user's primary calendar.",
				},
				title: {
					type: "string",
					description: "Required for create; for update, only to change it.",
				},
				start: {
					type: "string",
					description: `${TIME_DESCRIPTION} Required for create; for update, give with end to change the time.`,
				},
				end: {
					type: "string",
					description: `Same form as start; for an all-day event, the last day (inclusive). On create, omit for ${DEFAULT_EVENT_MINUTES} minutes, or one day.`,
				},
				location: {
					type: "string",
					description: "On update, an empty string removes it.",
				},
				description: {
					type: "string",
					description: "On update, an empty string removes it.",
				},
				response: {
					type: "string",
					enum: [...RESPONSES],
					description:
						"For respond: accepted (will attend), declined (will not) or tentative (maybe).",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const operation = OPERATIONS.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					calendarChangeWords(locale).operationInvalid(
						String(JSON.stringify(input.operation)),
					),
				);
			}
			let change: NewCalendarChange;
			switch (operation) {
				case "create":
					change = createChange(input, locale, now());
					break;
				case "update":
					change = updateChange(input, locale);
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
			return proposeChange(deps.desk, user, change, locale);
		},
	};
}

function createChange(
	input: ChangeCalendarEventInput,
	locale: Locale,
	now: number,
): NewCalendarChange {
	const title = requireTitle(input.title, locale);
	const time = requireEventTime(input.start, input.end, locale);
	if (startsInPast(time, now)) {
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
		changes.time = requireEventTime(input.start, input.end, locale);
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
