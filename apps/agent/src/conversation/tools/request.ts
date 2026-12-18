import type { ThreadStore } from "../../questions/store";
import type { ReminderTarget } from "../../reminders/reminders";
import type {
	ConversationTool,
	GitHubOperations,
	RequestEventLog,
	UserRegistry,
} from "../../types";
import { ToolError } from "../errors";
import { type CancelRequestOutput, cancelRequest } from "./cancel-request";
import {
	type HandOverRequestInput,
	type HandOverRequestOutput,
	handOverRequest,
} from "./hand-over-request";
import {
	type PauseRemindersOutput,
	pauseRequestReminders,
	resumeRequestReminders,
} from "./pause-reminders";
import { requestWords } from "./request-messages";
import { ISSUE_NUMBER_PROPERTY } from "./thread-request";

/**
 * What `request` does: `cancel` drops the thread's latest request, `hand_over` changes a request's requester, and
 * `pause_reminders` and `resume_reminders` stop and restart the agent's reminders about a request's open questions
 * and decisions.
 */
export type RequestOperation =
	| "cancel"
	| "hand_over"
	| "pause_reminders"
	| "resume_reminders";

const OPERATIONS: readonly RequestOperation[] = [
	"cancel",
	"hand_over",
	"pause_reminders",
	"resume_reminders",
];

/**
 * The input of `request`, as the model sends it. `cancel` reads nothing else; `hand_over` reads the fields of
 * {@link HandOverRequestInput}; `pause_reminders` reads `until` and `issue_number`; `resume_reminders` reads
 * `issue_number`.
 */
export interface RequestInput extends Partial<HandOverRequestInput> {
	operation: RequestOperation;
	/**
	 * For `pause_reminders`: the end of a postponement, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` in JST; left out to stop
	 * them.
	 */
	until?: string;
}

/** What `request` returns to the model: the output of its operation. */
export type RequestOutput =
	| CancelRequestOutput
	| HandOverRequestOutput
	| PauseRemindersOutput;

/** What {@link requestTool} needs. */
export interface RequestToolDeps {
	/** The thread's SQLite. */
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	/** Where `cancel` records the request's milestone (D1's `request_events`). */
	events: RequestEventLog;
	/**
	 * Schedules a reminder on the thread Agent (its `this.schedule(at, "sendReminder", target)`), for the end of a
	 * postponement by `pause_reminders`.
	 */
	schedule: (at: Date, target: ReminderTarget) => Promise<void>;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Builds the conversation tool `request`, which takes what to do with one of the thread's requests as `operation`:
 *
 * - `cancel` drops the thread's latest request while it is being planned or waits for answers (`cancelRequest`).
 * - `hand_over` makes another registered user the requester of one of the thread's requests (`handOverRequest`).
 * - `pause_reminders` stops, or with `until` postpones, the agent's own reminders about a request's open questions
 *   and decisions (`pauseRequestReminders`).
 * - `resume_reminders` lifts that pause (`resumeRequestReminders`).
 *
 * Register it in the turn's `ToolRegistry` while the thread has a request that is not cancelled. The reminders' pause
 * is part of the request, so turning the `reminders` tool group off leaves it.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an unknown operation or a `hand_over` without `user_id` (the model can fix
 *   both), or as the operation refuses its input.
 * @feature request
 */
export function requestTool(
	deps: RequestToolDeps,
): ConversationTool<RequestInput, RequestOutput> {
	return {
		name: "request",
		description: [
			"Act on a request in this thread.",
			"cancel cancels this thread's latest request; use it only when the user who made the request asks to drop it.",
			"hand_over makes another registered user the requester.",
			"pause_reminders stops the agent's own reminders about a request's unanswered questions and decisions, or with `until` holds them until that date; resume_reminders restarts them.",
			"These are not the reminders users set in the thread.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"cancel: cancel this thread's latest request; hand_over: change the requester; pause_reminders: stop or postpone the agent's reminders about a request; resume_reminders: restart them.",
				},
				user_id: {
					type: "string",
					description: "For hand_over: the chat user ID of the new requester.",
				},
				until: {
					type: "string",
					description:
						"For pause_reminders: YYYY-MM-DD or YYYY-MM-DDTHH:MM in JST to hold them until. Omit to stop them.",
				},
				issue_number: {
					...ISSUE_NUMBER_PROPERTY,
					description: `For hand_over, pause_reminders and resume_reminders: ${ISSUE_NUMBER_PROPERTY.description}`,
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "cancel":
					return cancelRequest(deps, {}, context);
				case "hand_over":
					return handOverRequest(
						deps,
						{ user_id: input.user_id ?? "", issue_number: input.issue_number },
						context,
					);
				case "pause_reminders":
					return pauseRequestReminders(
						deps,
						{ until: input.until, issue_number: input.issue_number },
						context,
					);
				case "resume_reminders":
					return resumeRequestReminders(
						deps,
						{ issue_number: input.issue_number },
						context,
					);
				default:
					throw new ToolError(
						requestWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}
