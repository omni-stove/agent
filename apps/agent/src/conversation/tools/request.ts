import type { ThreadStore } from "../../questions/store";
import type { ReferenceLedger } from "../../references/types";
import type { ReminderTarget } from "../../reminders/reminders";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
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
import { type ReadRequestOutput, readRequest } from "./request-read";
import { ISSUE_NUMBER_PROPERTY } from "./thread-request";

/**
 * What `request` does: `cancel` drops the thread's latest request, `hand_over` changes a request's requester,
 * `pause_reminders` and `resume_reminders` stop and restart the agent's reminders about a request's open questions
 * and decisions, and `read` reads how the thread's filed request is going.
 */
export type RequestOperation =
	| "cancel"
	| "hand_over"
	| "pause_reminders"
	| "resume_reminders"
	| "read";

/** The operations that act on the thread's latest request, held back while it is missing or cancelled. */
const CHANGE_OPERATIONS: readonly RequestOperation[] = [
	"cancel",
	"hand_over",
	"pause_reminders",
	"resume_reminders",
];

/** The operations that read the thread's newest filed request, held back while there is none. */
const READ_OPERATIONS: readonly RequestOperation[] = ["read"];

const OPERATIONS: readonly RequestOperation[] = [
	...CHANGE_OPERATIONS,
	...READ_OPERATIONS,
];

/**
 * The input of `request`, as the model sends it. `cancel` and `read` read nothing else; `hand_over` reads the fields
 * of {@link HandOverRequestInput}; `pause_reminders` reads `until` and `issue_number`; `resume_reminders` reads
 * `issue_number`.
 */
export interface RequestInput extends Partial<HandOverRequestInput> {
	operation: RequestOperation;
	/**
	 * For `pause_reminders`: the end of a postponement, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` in the user's time zone; left out to stop
	 * them.
	 */
	until?: string;
}

/** What `request` returns to the model: the output of its operation. */
export type RequestOutput =
	| CancelRequestOutput
	| HandOverRequestOutput
	| PauseRemindersOutput
	| ReadRequestOutput;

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
	/** The planner and issue-worker runs in flight, which `read` lists (D1's `runs`). */
	runs: IssueRunLookup;
	/** The materials of the requests' parent issues, which `read` lists. */
	ledger: ReferenceLedger;
	/**
	 * Why `cancel`, `hand_over`, `pause_reminders` and `resume_reminders` are not offered (the thread has no request,
	 * or its latest one is cancelled), or `null` to offer them.
	 */
	blocked: string | null;
	/** Why `read` is not offered (the thread has no filed request), or `null` to offer it. */
	unfiled: string | null;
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
 * - `read` reads how the thread's newest filed request is going (its parent issue and sub-issues, the runs in
 *   flight, the issues each waits for) and the materials on its parent issue (`readRequest`).
 *
 * Only the operations allowed now are in the schema: the first four unless `deps.blocked` is given, `read` unless
 * `deps.unfiled` is. Register it in the turn's `ToolRegistry` while either is offered. The reminders' pause is part of
 * the request, so turning the `reminders` tool group off leaves it.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an unknown operation or a `hand_over` without `user_id` (the model can fix
 *   both), with `deps.blocked` or `deps.unfiled` as the final answer for an operation held back, or as the
 *   operation refuses its input.
 * @example
 *   requestTool({ ...deps, blocked: null, unfiled: words.notFiledYet }); // a request being planned without its parent issue
 * @feature request
 */
export function requestTool(
	deps: RequestToolDeps,
): ConversationTool<RequestInput, RequestOutput> {
	const { blocked, unfiled } = deps;
	const changes = blocked === null;
	const operations = [
		...(changes ? CHANGE_OPERATIONS : []),
		...(unfiled === null ? READ_OPERATIONS : []),
	];
	return {
		name: "request",
		description: [
			"Act on a request in this thread.",
			...(changes
				? [
						"cancel cancels this thread's latest request; use it only when the user who made the request asks to drop it.",
						"hand_over makes another registered user the requester.",
						"pause_reminders stops the agent's own reminders about a request's unanswered questions and decisions, or with `until` holds them until that date; resume_reminders restarts them.",
					]
				: []),
			...(unfiled === null
				? [
						"read reads how this thread's request is going and what materials it has; answer follow-up questions from `issues` and `materials`.",
					]
				: []),
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...operations],
				},
				...(changes
					? {
							user_id: {
								type: "string",
								description:
									"For hand_over: the chat user ID of the new requester.",
							},
							until: {
								type: "string",
								description:
									"For pause_reminders: YYYY-MM-DD or YYYY-MM-DDTHH:MM in the user's time zone to hold them until. Omit to stop them.",
							},
							issue_number: {
								...ISSUE_NUMBER_PROPERTY,
								description: `For hand_over, pause_reminders and resume_reminders: ${ISSUE_NUMBER_PROPERTY.description}`,
							},
						}
					: {}),
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const operation = OPERATIONS.find((each) => each === input.operation);
			const heldBack =
				operation === undefined
					? null
					: CHANGE_OPERATIONS.includes(operation)
						? blocked
						: unfiled;
			if (heldBack !== null) {
				// Posted as it is, as the stand-in of a held-back tool would, so the thread hears the reason from code.
				throw new ToolError(heldBack, { final: true });
			}
			switch (operation) {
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
				case "read":
					return readRequest(deps, context);
				default:
					throw new ToolError(
						requestWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							operations,
						),
					);
			}
		},
	};
}
