import { calendarChangeWords } from "../../calendar-changes/messages";
import type { EventResponse } from "../../google/calendar-events";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import {
	type CalendarChangeProposer,
	type CalendarChangeToolOutput,
	proposeChange,
	requireEventRef,
} from "./calendar-change-input";

const RESPONSES: readonly EventResponse[] = [
	"accepted",
	"declined",
	"tentative",
];

/** The input of `respond_to_calendar_event`, as the model sends it. */
export interface RespondToCalendarEventInput {
	/** The `id` of the event as `list_calendar_events` returned it. */
	event_id: string;
	calendar_id?: string;
	response: EventResponse;
}

/**
 * Builds the conversation tool `respond_to_calendar_event`, with which a user has the agent answer an invitation
 * in their own Google Calendar (attend, not attend, maybe). Nothing is sent by the tool: the desk reads the event,
 * refuses one the requester is not invited to or organizes, and records the answer, whose card in `posts` the
 * requester confirms with 「実行する」 (`handleCalendarChangeAction`).
 *
 * @param deps `desk` is the thread's one `CalendarChangeDesk`.
 */
export function respondToCalendarEventTool(deps: {
	desk: CalendarChangeProposer;
}): ConversationTool<RespondToCalendarEventInput, CalendarChangeToolOutput> {
	return {
		name: "respond_to_calendar_event",
		description: [
			"Answer an invitation in the user's Google Calendar, after they confirm it on a card this posts; the organizer sees the answer.",
			"Name the event by the id and calendar_id from list_calendar_events.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				event_id: { type: "string" },
				calendar_id: {
					type: "string",
					description: "As list_calendar_events returned it.",
				},
				response: {
					type: "string",
					enum: [...RESPONSES],
					description:
						"accepted: will attend; declined: will not; tentative: maybe.",
				},
			},
			required: ["event_id", "response"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const ref = requireEventRef(input, locale);
			const response = RESPONSES.find((value) => value === input.response);
			if (response === undefined) {
				throw new ToolError(
					calendarChangeWords(locale).responseInvalid(
						JSON.stringify(input.response),
					),
				);
			}
			return proposeChange(
				deps.desk,
				user,
				{ operation: "respond", ...ref, response },
				locale,
			);
		},
	};
}
