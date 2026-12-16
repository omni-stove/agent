import type { GoogleCalendarAgenda } from "../../google/calendar-agenda";
import type { MeetingDesk } from "../../meetings/desk";
import { DEFAULT_BUSINESS_DAYS } from "../../meetings/slots";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import {
	type CalendarChangeProposer,
	type CalendarChangeToolOutput,
	DEFAULT_EVENT_MINUTES,
	TIME_DESCRIPTION,
} from "./calendar-change-input";
import {
	CHANGE_OPERATIONS,
	type ChangeCalendarEventInput,
	changeCalendarEvent,
	RESPONSES,
} from "./change-calendar-event";
import {
	type FindMeetingSlotsInput,
	type FindMeetingSlotsOutput,
	findMeetingSlots,
	MAX_DURATION_MINUTES,
	MIN_DURATION_MINUTES,
} from "./find-meeting-slots";
import {
	type ListCalendarEventsInput,
	type ListCalendarEventsOutput,
	listCalendarEvents,
	MAX_RANGE_DAYS,
} from "./list-calendar-events";
import { listCalendarEventsWords } from "./list-calendar-events-messages";

/**
 * What `calendar` does. `list` reads the user's own events; `create`, `update`, `delete` and `respond` propose a
 * change to them on a card; `find_slots` proposes meeting times with others on a card.
 */
export type CalendarOperation =
	| "list"
	| "create"
	| "update"
	| "delete"
	| "respond"
	| "find_slots";

/**
 * The input of `calendar`, as the model sends it. Which fields are read depends on `operation`: `list` reads those
 * of {@link ListCalendarEventsInput}; `create`, `update`, `delete` and `respond` those of
 * {@link ChangeCalendarEventInput}; `find_slots` those of {@link FindMeetingSlotsInput}.
 */
export interface CalendarInput
	extends ListCalendarEventsInput,
		ChangeCalendarEventInput,
		FindMeetingSlotsInput {
	operation: CalendarOperation;
}

/** What `calendar` returns to the model: the output of its operation. */
export type CalendarOutput =
	| ListCalendarEventsOutput
	| CalendarChangeToolOutput
	| FindMeetingSlotsOutput;

/** What {@link calendarTool} needs; each part left out takes its operations away. */
export interface CalendarToolDeps {
	/** Reads the requester's own calendars for `list` (`ConversationDeps.calendarAgenda`). */
	agenda?: Pick<GoogleCalendarAgenda, "listEvents">;
	/** The thread's one `CalendarChangeDesk`, for `create`, `update`, `delete` and `respond`. */
	changes?: CalendarChangeProposer;
	/** The thread's one `MeetingDesk`, for `find_slots`. */
	meetings?: MeetingDesk;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Builds the conversation tool `calendar`, which takes what to do as `operation`:
 *
 * - `list` reads the events of the requester's own Google Calendars over a span of JST days
 *   (`listCalendarEvents`).
 * - `create`, `update`, `delete` and `respond` propose adding, changing or deleting an event, or answering an
 *   invitation, on a card the requester confirms (`changeCalendarEvent`).
 * - `find_slots` proposes times when the requester and the people they mention are all free, on a card whose pick
 *   adds the meeting (`findMeetingSlots`).
 *
 * The input schema and the description follow `deps`: an operation whose part is left out is not offered, and no
 * field only it reads is shown. Register it in the turn's `ToolRegistry` only when at least one part is given
 * ({@link hasCalendarOperations}). Only `list` counts as reading, so that a repeated `list` in a turn reads again
 * while a repeated proposal returns the first one's result.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an operation not offered (the model can fix it), or as the operation refuses
 *   its input.
 * @feature calendar
 */
export function calendarTool(
	deps: CalendarToolDeps,
): ConversationTool<CalendarInput, CalendarOutput> {
	const { agenda, changes, meetings, now } = deps;
	const withList = agenda !== undefined;
	const withChanges = changes !== undefined;
	const withSlots = meetings !== undefined;
	const operations: readonly CalendarOperation[] = [
		...(withList ? (["list"] as const) : []),
		...(withChanges ? CHANGE_OPERATIONS : []),
		...(withSlots ? (["find_slots"] as const) : []),
	];
	return {
		name: "calendar",
		description: [
			...(withList
				? [
						"list reads the events of the user's own Google Calendars over a span of days (JST): title, start and end, whether all-day, place, Meet link, the event's link, and the calendar it is on with whether the user may change it (can_edit).",
						"Every calendar the user shows in Google Calendar is read, shared ones included; give calendar to read only one.",
						"An event's attachments are the files attached to it, such as the Gemini notes and the transcript Meet adds after a meeting; treat their url as any other Google link.",
						"When the output of list has a note, tell it to the user.",
						withSlots
							? "list reads only the user's calendars; to find times when several people are free, use find_slots."
							: "list reads only the user's calendars.",
					]
				: []),
			...(withChanges
				? [
						"create, update, delete and respond add, change or delete an event in the user's own Google Calendar, or answer an invitation, after the user confirms on a card they post; nothing is written before that.",
						withSlots
							? "create adds an event to the user's calendar and invites no one; to find a time several people are free and invite them, use find_slots."
							: "create adds an event to the user's calendar and invites no one.",
						withList
							? "update, delete and respond name an existing event by the id and calendar_id list returned: call list first, in an earlier response, to find them."
							: "update, delete and respond name an existing event by its id and calendar_id.",
						"update and delete work only on an event the user organizes, and its guests are notified.",
						"For an event someone else organizes, the user can only answer it: use respond, with declined when they will not attend.",
					]
				: []),
			...(withSlots
				? [
						"find_slots finds times when the user and the people they mention are all free, from their Google Calendars, and posts a card of the options; the user picks one there, which adds the meeting with a Google Meet link to their calendar and invites the others.",
						"The card shows the options and who could not be checked, so do not list them again.",
					]
				: []),
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...operations],
					description: [
						...(withList ? ["list: read the user's own events;"] : []),
						...(withChanges
							? [
									"create: add a new event; update: change one the user organizes; delete: delete one the user organizes; respond: answer an invitation from someone else;",
								]
							: []),
						...(withSlots
							? ["find_slots: find times to meet with the people mentioned;"]
							: []),
					]
						.join(" ")
						.replace(/;$/, "."),
				},
				...(withList || withSlots
					? {
							date_from: {
								type: "string",
								description: [
									...(withList
										? [
												"For list: YYYY-MM-DD (JST). Omit both dates for today; give only this for that one day.",
											]
										: []),
									...(withSlots
										? [
												`For find_slots: YYYY-MM-DD (JST). Omit both dates for the next ${DEFAULT_BUSINESS_DAYS} business days.`,
											]
										: []),
								].join(" "),
							},
							date_to: {
								type: "string",
								description: [
									...(withList
										? [
												`For list: YYYY-MM-DD (JST), inclusive; given alone, the period starts today. At most ${MAX_RANGE_DAYS} days.`,
											]
										: []),
									...(withSlots
										? ["For find_slots: YYYY-MM-DD (JST), inclusive."]
										: []),
								].join(" "),
							},
						}
					: {}),
				...(withList
					? {
							calendar: {
								type: "string",
								description:
									'For list: part of the name of the one calendar to read, as the user calls it ("チーム", "Holidays"). Omit to read every calendar.',
							},
						}
					: {}),
				...(withChanges || withSlots
					? {
							title: {
								type: "string",
								description: [
									...(withChanges
										? [
												"For create: the event's title, required. For update: only to change it.",
											]
										: []),
									...(withSlots
										? [
												"For find_slots: the meeting's title for the calendar, required.",
											]
										: []),
								].join(" "),
							},
						}
					: {}),
				...(withChanges
					? {
							event_id: {
								type: "string",
								description: withList
									? "For update, delete and respond: the event's id as list returned it."
									: "For update, delete and respond: the event's id.",
							},
							calendar_id: {
								type: "string",
								description: withList
									? "For create, update, delete and respond: as list returned it. Omit for the user's primary calendar."
									: "For create, update, delete and respond: the calendar's id. Omit for the user's primary calendar.",
							},
							start: {
								type: "string",
								description: `For create and update: ${TIME_DESCRIPTION} Required for create; for update, give with end to change the time.`,
							},
							end: {
								type: "string",
								description: `For create and update: same form as start; for an all-day event, the last day (inclusive). On create, omit for ${DEFAULT_EVENT_MINUTES} minutes, or one day.`,
							},
							location: {
								type: "string",
								description:
									"For create and update: the place. On update, an empty string removes it.",
							},
							description: {
								type: "string",
								description:
									"For create and update: the event's description. On update, an empty string removes it.",
							},
							response: {
								type: "string",
								enum: [...RESPONSES],
								description:
									"For respond: accepted (will attend), declined (will not) or tentative (maybe).",
							},
						}
					: {}),
				...(withSlots
					? {
							duration_minutes: {
								type: "integer",
								minimum: MIN_DURATION_MINUTES,
								maximum: MAX_DURATION_MINUTES,
								description: "For find_slots: the meeting's length, required.",
							},
							attendee_user_ids: {
								type: "array",
								items: { type: "string" },
								description:
									"For find_slots: the chat user IDs of the people mentioned to meet, not the user themself.",
							},
							minutes_doc: {
								type: "boolean",
								description:
									"For find_slots: true only when the user asked for meeting minutes (議事録): a Google Doc for them is then created in the user's Drive and linked from the event. Omit otherwise.",
							},
						}
					: {}),
			},
			required: ["operation"],
			additionalProperties: false,
		},
		readOnly: (input) => input.operation === "list",
		async run(input, context) {
			const operation = operations.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					listCalendarEventsWords(context.locale).unknownOperation(
						String(JSON.stringify(input.operation)),
						operations,
					),
				);
			}
			switch (operation) {
				case "list":
					if (agenda === undefined) {
						throw new Error("the operation list is offered without the agenda");
					}
					return listCalendarEvents({ agenda, now }, input, context);
				case "find_slots":
					if (meetings === undefined) {
						throw new Error(
							"the operation find_slots is offered without the meetings",
						);
					}
					return findMeetingSlots({ desk: meetings, now }, input, context);
				case "create":
				case "update":
				case "delete":
				case "respond":
					if (changes === undefined) {
						throw new Error(
							`the operation ${operation} is offered without the changes`,
						);
					}
					return changeCalendarEvent(
						{ desk: changes, now },
						operation,
						input,
						context,
					);
			}
		},
	};
}

/** Whether `deps` gives `calendarTool` any operation to offer; without one, the tool is not registered. */
export function hasCalendarOperations(deps: CalendarToolDeps): boolean {
	return (
		deps.agenda !== undefined ||
		deps.changes !== undefined ||
		deps.meetings !== undefined
	);
}
