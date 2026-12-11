import { calendarChangeWords } from "../../calendar-changes/messages";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import {
	type CalendarChangeProposer,
	type CalendarChangeToolOutput,
	calendarIdOf,
	DEFAULT_EVENT_MINUTES,
	MAX_DESCRIPTION_LENGTH,
	MAX_LOCATION_LENGTH,
	optionalText,
	proposeChange,
	requireEventTime,
	requireTitle,
	startsInPast,
	TIME_DESCRIPTION,
} from "./calendar-change-input";

/** The input of `create_calendar_event`, as the model sends it. */
export interface CreateCalendarEventInput {
	title: string;
	/** `YYYY-MM-DDTHH:mm` or `YYYY-MM-DD` in JST. */
	start: string;
	/** Of the same kind as `start`; an all-day one is the last day, inclusive. */
	end?: string;
	location?: string;
	description?: string;
	/** Defaults to the primary calendar. */
	calendar_id?: string;
}

/**
 * Builds the conversation tool `create_calendar_event`, with which a user has the agent add an event to their own
 * Google Calendar. Nothing is written by the tool: it records the event as a proposal (`CalendarChangeDesk`) and
 * returns its card in `posts`, on which the requester presses 「実行する」 to add it (`handleCalendarChangeAction`).
 * An event starting before now is refused.
 *
 * @param deps `desk` is the thread's one `CalendarChangeDesk`; `now` defaults to `Date.now`.
 */
export function createCalendarEventTool(deps: {
	desk: CalendarChangeProposer;
	now?: () => number;
}): ConversationTool<CreateCalendarEventInput, CalendarChangeToolOutput> {
	const now = deps.now ?? Date.now;
	return {
		name: "create_calendar_event",
		description: [
			"Add an event to the user's own Google Calendar, after they confirm it on a card this posts; no one is invited.",
			"To find a time several people are free and invite them, use find_meeting_slots instead.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				title: { type: "string" },
				start: { type: "string", description: TIME_DESCRIPTION },
				end: {
					type: "string",
					description: `Same form as start; for an all-day event, the last day (inclusive). Omit for ${DEFAULT_EVENT_MINUTES} minutes, or one day.`,
				},
				location: { type: "string" },
				description: { type: "string" },
				calendar_id: {
					type: "string",
					description: "Omit for the user's primary calendar.",
				},
			},
			required: ["title", "start"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const title = requireTitle(input.title, locale);
			const time = requireEventTime(input.start, input.end, locale);
			if (startsInPast(time, now())) {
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
			return proposeChange(
				deps.desk,
				user,
				{
					operation: "create",
					calendarId: calendarIdOf(input.calendar_id),
					event: {
						title,
						time,
						...(location === undefined || location === ""
							? {}
							: { location }),
						...(description === undefined || description === ""
							? {}
							: { description }),
					},
				},
				locale,
			);
		},
	};
}
