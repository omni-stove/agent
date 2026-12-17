import type { ThreadStore } from "../../questions/store";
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
import { requestWords } from "./request-messages";
import { ISSUE_NUMBER_PROPERTY } from "./thread-request";

/** What `request` does: `cancel` drops the thread's latest request, and `hand_over` changes a request's requester. */
export type RequestOperation = "cancel" | "hand_over";

const OPERATIONS: readonly RequestOperation[] = ["cancel", "hand_over"];

/**
 * The input of `request`, as the model sends it. `cancel` reads nothing else; `hand_over` reads the fields of
 * {@link HandOverRequestInput}.
 */
export interface RequestInput extends Partial<HandOverRequestInput> {
	operation: RequestOperation;
}

/** What `request` returns to the model: the output of its operation. */
export type RequestOutput = CancelRequestOutput | HandOverRequestOutput;

/**
 * Builds the conversation tool `request`, which takes what to do with one of the thread's requests as `operation`:
 *
 * - `cancel` drops the thread's latest request while it is being planned or waits for answers (`cancelRequest`).
 * - `hand_over` makes another registered user the requester of one of the thread's requests (`handOverRequest`).
 *
 * Register it in the turn's `ToolRegistry` while the thread has a request that is not cancelled.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an unknown operation or a `hand_over` without `user_id` (the model can fix
 *   both), or as the operation refuses its input.
 * @feature request
 */
export function requestTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	events: RequestEventLog;
}): ConversationTool<RequestInput, RequestOutput> {
	return {
		name: "request",
		description: [
			"Act on a request in this thread.",
			"cancel cancels this thread's latest request; use it only when the user who made the request asks to drop it.",
			"hand_over makes another registered user the requester.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"cancel: cancel this thread's latest request; hand_over: change the requester.",
				},
				user_id: {
					type: "string",
					description: "For hand_over: the chat user ID of the new requester.",
				},
				issue_number: {
					...ISSUE_NUMBER_PROPERTY,
					description: `For hand_over: ${ISSUE_NUMBER_PROPERTY.description}`,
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
