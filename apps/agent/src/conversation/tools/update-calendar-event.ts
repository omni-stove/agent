import { calendarChangeWords } from "../../calendar-changes/messages";
import type { CalendarEventChanges } from "../../calendar-changes/store";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import {
	type CalendarChangeProposer,
	type CalendarChangeToolOutput,
	isBlank,
	MAX_DESCRIPTION_LENGTH,
	MAX_LOCATION_LENGTH,
	optionalText,
	proposeChange,
	requireEventRef,
	requireEventTime,
	requireTitle,
	TIME_DESCRIPTION,
} from "./calendar-change-input";

/** The input of `update_calendar_event`, as the model sends it; a field left out is kept. */
export interface UpdateCalendarEventInput {
	/** The `id` of the event as `list_calendar_events` returned it. */
	event_id: string;
	calendar_id?: string;
	title?: string;
	/** Both or neither: `YYYY-MM-DDTHH:mm`, or `YYYY-MM-DD` for all-day (the end the last day, inclusive), in JST. */
	start?: string;
	end?: string;
	/** An empty string clears it. */
	location?: string;
	description?: string;
}

/**
 * Builds the conversation tool `update_calendar_event`, with which a user has the agent change an event they
 * organize in their own Google Calendar. Nothing is written by the tool: the desk reads the event, refuses one
 * someone else organizes, and records the change, whose card in `posts` shows the event before and after and that
 * its guests will be notified; the requester presses 「実行する」 there to make it (`handleCalendarChangeAction`).
 *
 * @param deps `desk` is the thread's one `CalendarChangeDesk`.
 */
export function updateCalendarEventTool(deps: {
	desk: CalendarChangeProposer;
}): ConversationTool<UpdateCalendarEventInput, CalendarChangeToolOutput> {
	return {
		name: "update_calendar_event",
		description: [
			"Change an event the user organizes in their Google Calendar, after they confirm it on a card this posts, which shows it before and after.",
			"Name the event by the id and calendar_id from list_calendar_events. Its guests are notified of the change.",
			"For an event someone else organizes, the user can only answer it with respond_to_calendar_event.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				event_id: { type: "string" },
				calendar_id: {
					type: "string",
					description: "As list_calendar_events returned it.",
				},
				title: { type: "string" },
				start: {
					type: "string",
					description: `${TIME_DESCRIPTION} Give with end to change the time.`,
				},
				end: {
					type: "string",
					description:
						"Same form as start; for an all-day event, the last day (inclusive).",
				},
				location: {
					type: "string",
					description: "An empty string removes it.",
				},
				description: {
					type: "string",
					description: "An empty string removes it.",
				},
			},
			required: ["event_id"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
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
			return proposeChange(
				deps.desk,
				user,
				{ operation: "update", ...ref, changes },
				locale,
			);
		},
	};
}
