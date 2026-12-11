import type { ConversationTool } from "../../types";
import {
	type CalendarChangeProposer,
	type CalendarChangeToolOutput,
	proposeChange,
	requireEventRef,
} from "./calendar-change-input";

/** The input of `delete_calendar_event`, as the model sends it. */
export interface DeleteCalendarEventInput {
	/** The `id` of the event as `list_calendar_events` returned it. */
	event_id: string;
	calendar_id?: string;
}

/**
 * Builds the conversation tool `delete_calendar_event`, with which a user has the agent delete an event they
 * organize from their own Google Calendar. Nothing is deleted by the tool: the desk reads the event, refuses one
 * someone else organizes, and records the deletion, whose card in `posts` shows the event and that its guests will
 * be notified; the requester presses 「実行する」 there to delete it (`handleCalendarChangeAction`).
 *
 * @param deps `desk` is the thread's one `CalendarChangeDesk`.
 */
export function deleteCalendarEventTool(deps: {
	desk: CalendarChangeProposer;
}): ConversationTool<DeleteCalendarEventInput, CalendarChangeToolOutput> {
	return {
		name: "delete_calendar_event",
		description: [
			"Delete an event the user organizes from their Google Calendar, after they confirm it on a card this posts.",
			"Name the event by the id and calendar_id from list_calendar_events. Its guests are notified of the cancellation.",
			"For an event someone else organizes, decline it with respond_to_calendar_event instead.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				event_id: { type: "string" },
				calendar_id: {
					type: "string",
					description: "As list_calendar_events returned it.",
				},
			},
			required: ["event_id"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			return proposeChange(
				deps.desk,
				user,
				{ operation: "delete", ...requireEventRef(input, locale) },
				locale,
			);
		},
	};
}
