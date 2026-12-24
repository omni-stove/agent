import type { AnswerDecisionOutput } from "../../decisions/answer-decision-tool";
import type { ThreadStore } from "../../questions/store";
import type { ReferenceLedger } from "../../references/types";
import type { ReminderTarget } from "../../reminders/reminders";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
	IssueThreadLookup,
	IssueUnlinker,
	RepoName,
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
import {
	type AnswerQuestion,
	type AnswerQuestionOutput,
	answerRequestOperation,
	type RequestAnswerInput,
} from "./request-answer";
import {
	changeRequestOperation,
	type DecisionAnswerer,
	type RequestChangeInput,
	type RequestChangeOutput,
} from "./request-change";
import { requestWords } from "./request-messages";
import {
	openRequestOperation,
	REQUEST_DESCRIPTION,
	type RequestOpenDeps,
	type RequestOpenInput,
	type RequestOpenOutput,
} from "./request-open";
import { type ReadRequestOutput, readRequest } from "./request-read";
import { ISSUE_NUMBER_PROPERTY } from "./thread-request";

/**
 * What `request` does: `open` files a new request for the planner (or, as a follow-up, the issue worker), `change`
 * changes or redoes what the agent does for a request (its plan, a filed issue, the worker's run or a pull request),
 * `cancel` drops the thread's latest request, `hand_over` changes a request's requester, `pause_reminders` and
 * `resume_reminders` stop and restart the agent's reminders about a request's open questions and decisions, `read`
 * reads how the thread's filed request is going, and `answer` records a reply to one of the thread's open questions
 * or decisions.
 */
export type RequestOperation =
	| "open"
	| "change"
	| "cancel"
	| "hand_over"
	| "pause_reminders"
	| "resume_reminders"
	| "read"
	| "answer";

/**
 * The operations offered in any thread, whatever its request's status: `open`, whose refusals (a request still being
 * planned, an unbound channel) are its own to post, and `change`, which names its own target.
 */
const ALWAYS_OPERATIONS: readonly RequestOperation[] = ["open", "change"];

/** The operations that act on the thread's latest request, held back while it is missing or cancelled. */
const LATEST_OPERATIONS: readonly RequestOperation[] = [
	"cancel",
	"hand_over",
	"pause_reminders",
	"resume_reminders",
];

/** The operations that read the thread's newest filed request, held back while there is none. */
const READ_OPERATIONS: readonly RequestOperation[] = ["read"];

/** The operation that answers the thread's open questions and decisions, held back while there are none. */
const ANSWER_OPERATIONS: readonly RequestOperation[] = ["answer"];

const OPERATIONS: readonly RequestOperation[] = [
	...ALWAYS_OPERATIONS,
	...LATEST_OPERATIONS,
	...READ_OPERATIONS,
	...ANSWER_OPERATIONS,
];

/**
 * The input of `request`, as the model sends it. `cancel` and `read` read nothing else; `open` reads the fields of
 * {@link RequestOpenInput}; `change` reads `target` and `instruction` ({@link RequestChangeInput}); `hand_over` reads
 * the fields of {@link HandOverRequestInput}; `pause_reminders` reads `until` and `issue_number`; `resume_reminders`
 * reads `issue_number`; `answer` reads `question_id`, `decision_id`, `option_id` and `custom_text`
 * ({@link RequestAnswerInput}).
 */
export interface RequestInput
	extends Partial<HandOverRequestInput>,
		RequestOpenInput,
		RequestChangeInput,
		RequestAnswerInput {
	operation: RequestOperation;
	/**
	 * For `pause_reminders`: the end of a postponement, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` in the user's time zone; left out to stop
	 * them.
	 */
	until?: string;
}

/** What `request` returns to the model: the output of its operation. */
export type RequestOutput =
	| RequestOpenOutput
	| RequestChangeOutput
	| CancelRequestOutput
	| HandOverRequestOutput
	| PauseRemindersOutput
	| ReadRequestOutput
	| AnswerQuestionOutput
	| AnswerDecisionOutput;

/** What {@link requestTool} needs. */
export interface RequestToolDeps
	extends Pick<
		RequestOpenDeps,
		| "directory"
		| "reader"
		| "files"
		| "threadId"
		| "threadUrl"
		| "requests"
		| "unbound"
	> {
	/** The thread's SQLite, where `open` opens a request. */
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	/** Where `cancel` and `change` record the request's milestones (D1's `request_events`). */
	events: RequestEventLog;
	/**
	 * Schedules a reminder on the thread Agent (its `this.schedule(at, "sendReminder", target)`), for the end of a
	 * postponement by `pause_reminders`.
	 */
	schedule: (at: Date, target: ReminderTarget) => Promise<void>;
	/**
	 * The planner, issue-worker and fix runs in flight, which `read` lists, `change` checks and `open` reads of other
	 * threads' requests (D1's `runs`).
	 */
	runs: IssueRunLookup;
	/** The materials of the requests' parent issues, which `read` lists and `open` registers. */
	ledger: ReferenceLedger;
	/**
	 * D1's `issue_links`: where `change` finds the request an issue belongs to, and forgets the manual issues it
	 * withdraws when it plans a request again.
	 */
	links: Pick<IssueThreadLookup, "find"> & IssueUnlinker;
	/**
	 * The thread's decisions (`DecisionDesk`), which `change` answers on a stuck PR and `answer` answers by
	 * `decision_id`.
	 */
	decisions: DecisionAnswerer;
	/**
	 * Records `answer`'s reply to one of the planner's questions (`QuestionDesk.answerWaiting`); given only while the
	 * thread's request waits for answers to its questions, `null` otherwise.
	 */
	questions: AnswerQuestion | null;
	/**
	 * The channel's repo, which `open` files on and `change` reads a bare issue number in; `null` for an unbound
	 * channel, where `open` refuses with `unbound`.
	 */
	repo: RepoName | null;
	/**
	 * Why `cancel`, `hand_over`, `pause_reminders` and `resume_reminders` are not offered (the thread has no request,
	 * or its latest one is cancelled), or `null` to offer them.
	 */
	blocked: string | null;
	/** Why `read` is not offered (the thread has no filed request), or `null` to offer it. */
	unfiled: string | null;
	/**
	 * Why `answer` is not offered (the thread has neither a question waiting for an answer nor an open decision), or
	 * `null` to offer it.
	 */
	unasked: string | null;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Builds the conversation tool `request`, which takes what to do with a request as `operation`:
 *
 * - `open` files a new request on the channel's repo for the planner, or with `follow_up` for the issue worker
 *   (`openRequestOperation`).
 * - `change` changes or redoes what the agent does for the request an issue or PR belongs to, or this thread's: the
 *   answer to a stuck PR's decision, a PR fix, a re-plan, a correction of an issue not started on, or the worker run
 *   again, chosen from where the target stands (`changeRequestOperation`).
 * - `cancel` drops the thread's latest request while it is being planned or waits for answers (`cancelRequest`).
 * - `hand_over` makes another registered user the requester of one of the thread's requests (`handOverRequest`).
 * - `pause_reminders` stops, or with `until` postpones, the agent's own reminders about a request's open questions
 *   and decisions (`pauseRequestReminders`).
 * - `resume_reminders` lifts that pause (`resumeRequestReminders`).
 * - `read` reads how the thread's newest filed request is going (its parent issue and sub-issues, the runs in
 *   flight, the issues each waits for) and the materials on its parent issue (`readRequest`).
 * - `answer` records a reply as the answer to one of the thread's open questions (by `question_id`) or open
 *   decisions (by `decision_id`), as one of its options or as free text (`answerRequestOperation`).
 *
 * Only the operations allowed now are in the schema: `open` always, with its fields, since what refuses it (a
 * request of the thread still being planned or waiting for answers, an unbound channel with `deps.unbound`) is posted
 * by `open` itself; `change` always, since the issue or PR to change is often another thread's; `cancel`, `hand_over`, `pause_reminders` and `resume_reminders` unless `deps.blocked` is given;
 * `read` unless `deps.unfiled` is; `answer`, with its four fields, unless `deps.unasked` is. Register it in the
 * turn's `ToolRegistry` of every registered user. The reminders' pause is part of the request, so turning the
 * `reminders` tool group off leaves it.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an unknown operation or a `hand_over` without `user_id` (the model can fix
 *   both), with `deps.blocked`, `deps.unfiled` or `deps.unasked` as the final answer for an operation held back, or
 *   as the operation refuses its input.
 * @example
 *   // offers `open` and `change` alone, `open` refusing with the channel's reason
 *   requestTool({
 *     ...deps,
 *     repo: null,
 *     unbound: channelWords(locale).notBound,
 *     questions: null,
 *     blocked: words.noRequest,
 *     unfiled: words.notFiledYet,
 *     unasked: words.nothingToAnswer,
 *   });
 * @feature request
 */
export function requestTool(
	deps: RequestToolDeps,
): ConversationTool<RequestInput, RequestOutput> {
	const { blocked, unfiled, unasked } = deps;
	const latest = blocked === null;
	const asked = unasked === null;
	const operations = [
		...ALWAYS_OPERATIONS,
		...(latest ? LATEST_OPERATIONS : []),
		...(unfiled === null ? READ_OPERATIONS : []),
		...(asked ? ANSWER_OPERATIONS : []),
	];
	return {
		name: "request",
		description: [
			"Act on a request in this thread, or on the request an issue or pull request belongs to.",
			"open starts planning a new request to build, change or fix something in the channel's repository: it hands it to the planner. Pass every link and file the user gives as material for the request.",
			"change changes or redoes what the agent does for a request: the plan, an issue already filed, the worker's run, or a pull request (review feedback, a change of approach, resolving its conflicts and CI failures). Name the issue or pull request as target and say what to change as instruction; which step it takes is decided from where it stands. When it returns status ask_target, nothing was done: show the user the candidates (number, title, state) and ask which one they mean, then call it again with that target.",
			...(latest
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
			...(asked
				? [
						"answer records the user's reply in words as the answer to one item of open_questions (give its id as question_id) or of open_decisions (give its id as decision_id); set the other id to null. Set option_id when the reply amounts to one of the item's options, otherwise custom_text, a self-contained statement of what the user wants in the user's language; set the other to null. An ordinal in the reply is the option at that position, counting from 1.",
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
				title: {
					type: "string",
					description:
						"For open: a short issue title summarizing the request, in the user's language.",
				},
				request: {
					type: "string",
					description: `For open: ${REQUEST_DESCRIPTION}`,
				},
				delegate_all: {
					type: "boolean",
					description:
						"For open: whether the user explicitly left every decision to the agent.",
				},
				reference_urls: {
					type: "array",
					items: { type: "string" },
					description: "For open: links to materials for the request.",
				},
				reference_files: {
					type: "array",
					items: { type: "integer" },
					description:
						"For open: the numbers in <files> of the attached files that are material for the request.",
				},
				related_checked: {
					type: "boolean",
					description:
						"For open: whether the requests an earlier call returned in `related` were already weighed.",
				},
				related_issue_urls: {
					type: "array",
					items: { type: "string" },
					description:
						"For open: the `url` of each request in `related` this one overlaps, builds on or should wait for.",
				},
				follow_up: {
					type: "boolean",
					description:
						"For open: whether to hand it to the issue worker without the planner, as an addition to the requests in related_issue_urls. Only when the user chose that.",
				},
				target: {
					type: ["string", "null"],
					description:
						"For change: the issue or pull request as the user names it: #12, owner/name#12 or its GitHub URL, issue and pull request numbers alike. null for this thread's request when the user names none.",
				},
				instruction: {
					type: ["string", "null"],
					description:
						"For change: what to change, self-contained, in the user's language, with what the posts and <history> say of it; null when they only ask to do it again.",
				},
				...(latest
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
				...(asked
					? {
							question_id: {
								type: ["string", "null"],
								description:
									"For answer: the id of the item of open_questions the reply answers; null when it answers a decision.",
							},
							decision_id: {
								type: ["integer", "null"],
								description:
									"For answer: the id of the item of open_decisions the reply answers; null when it answers a question.",
							},
							option_id: {
								type: ["string", "null"],
								description:
									"For answer: the id of the option the reply amounts to; null when custom_text is given.",
							},
							custom_text: {
								type: ["string", "null"],
								description:
									"For answer: the reply as a self-contained statement in the user's language, when it fits no option; null when option_id is given.",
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
				operation === undefined || ALWAYS_OPERATIONS.includes(operation)
					? null
					: LATEST_OPERATIONS.includes(operation)
						? blocked
						: ANSWER_OPERATIONS.includes(operation)
							? unasked
							: unfiled;
			if (heldBack !== null) {
				// Posted as it is, as the stand-in of a held-back tool would, so the thread hears the reason from code.
				throw new ToolError(heldBack, { final: true });
			}
			switch (operation) {
				case "open":
					return openRequestOperation(
						deps,
						{
							title: input.title,
							request: input.request,
							delegate_all: input.delegate_all,
							reference_urls: input.reference_urls,
							reference_files: input.reference_files,
							related_checked: input.related_checked,
							related_issue_urls: input.related_issue_urls,
							follow_up: input.follow_up,
						},
						context,
					);
				case "change":
					return changeRequestOperation(
						deps,
						{ target: input.target, instruction: input.instruction },
						context,
					);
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
				case "answer":
					return answerRequestOperation(
						deps,
						{
							question_id: input.question_id ?? null,
							decision_id: input.decision_id ?? null,
							option_id: input.option_id ?? null,
							custom_text: input.custom_text ?? null,
						},
						context,
					);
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
