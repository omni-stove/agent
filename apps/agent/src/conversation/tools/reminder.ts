import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
import { noticeWords } from "../../notices/messages";
import type { NoticeStore } from "../../notices/store";
import type { ConversationTool } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { ToolError } from "../errors";
import {
	type PauseRemindersOutput,
	pauseRequestReminders,
	type RequestRemindersDeps,
	resumeRequestReminders,
} from "./pause-reminders";
import {
	type CancelReminderOutput,
	cancelReminder,
	DEFAULT_AGENDA_CRON,
	type ListRemindersOutput,
	listReminders,
	type SetReminderInput,
	type SetReminderOutput,
	setReminder,
} from "./reminders";
import { ISSUE_NUMBER_PROPERTY } from "./thread-request";
import type { UnavailableToolOutput } from "./unavailable-tool";

/**
 * What `reminder` does. `set`, `list` and `cancel` act on the reminders users set in the thread; `pause_request` and
 * `resume_request` on the agent's own reminders about a request's open questions and decisions.
 */
export type ReminderOperation =
	| "set"
	| "list"
	| "cancel"
	| "pause_request"
	| "resume_request";

const NOTICE_OPERATIONS: readonly ReminderOperation[] = [
	"set",
	"list",
	"cancel",
];
const REQUEST_OPERATIONS: readonly ReminderOperation[] = [
	"pause_request",
	"resume_request",
];

/**
 * The input of `reminder`, as the model sends it. Which fields are read depends on `operation`: `set` reads those of
 * {@link SetReminderInput}; `list` reads nothing; `cancel` reads `id`; `pause_request` reads `until` and
 * `issue_number`; `resume_request` reads `issue_number`.
 */
export interface ReminderInput extends SetReminderInput {
	operation: ReminderOperation;
	/** For `cancel`: the reminder's ID. */
	id?: number;
	/** For `pause_request`: the end of a postponement, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` in JST; left out to stop. */
	until?: string;
	/** For `pause_request` and `resume_request`: the request's parent issue number. */
	issue_number?: number;
}

/** What `reminder` returns to the model: the output of its operation, or the reason the requests' part is off. */
export type ReminderOutput =
	| SetReminderOutput
	| ListRemindersOutput
	| CancelReminderOutput
	| PauseRemindersOutput
	| UnavailableToolOutput;

/** What `set`, `list` and `cancel` need. */
export interface ReminderNoticeDeps {
	/** Holds the thread's reminders. */
	store: NoticeStore;
	/** `ThreadSessionDeps.scheduleNotice`. */
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	/** `ThreadSessionDeps.cancelNotice`. */
	cancelNotice: (scheduleId: string) => Promise<boolean>;
	/** The thread's channel while it is bound to a repo, else `null`. */
	channel: ChatChannel | null;
	/** Tells the agent's admins, who may cancel anyone's reminder. */
	admins: AdminCheck;
	/** `true` while the user's calendar can be read for morning agendas (`ConversationDeps.calendarAgenda`). */
	agenda: boolean;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/** What {@link reminderTool} needs. */
export interface ReminderToolDeps {
	/** Left out while the thread's reminders cannot be kept, which takes `set`, `list` and `cancel` away. */
	notices?: ReminderNoticeDeps;
	/**
	 * What `pause_request` and `resume_request` need, or, while they cannot be used in this turn (no request in the
	 * right state, the user has no GitHub link, ...), the reason to reply with, in the thread's language.
	 */
	requests: RequestRemindersDeps | string;
}

/**
 * Builds the conversation tool `reminder`, which takes what to do as `operation`:
 *
 * - `set` sets a reminder or a morning agenda (`setReminder`); anyone in the thread may.
 * - `list` lists the thread's active reminders (`listReminders`); anyone in the thread may.
 * - `cancel` cancels one by its ID (`cancelReminder`); only who set it and the agent's admins may.
 * - `pause_request` stops, or with `until` postpones, the agent's own reminders about a request's open questions
 *   and decisions (`pauseRequestReminders`); only a registered user may.
 * - `resume_request` lifts that pause (`resumeRequestReminders`); only a registered user may.
 *
 * The input schema follows `deps`: without `deps.notices`, `operation` offers only `pause_request` and
 * `resume_request` and no field of the others is shown; without an agenda, `agenda` is not shown. While
 * `deps.requests` is a reason, `pause_request` and `resume_request` return it as `reply` and do nothing, as the
 * stand-in of a held-back tool does. Register it in the turn's `ToolRegistry`.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an operation not offered (the model can fix it), or as the operation refuses
 *   its input.
 */
export function reminderTool(
	deps: ReminderToolDeps,
): ConversationTool<ReminderInput, ReminderOutput> {
	const { notices, requests } = deps;
	const operations =
		notices === undefined
			? REQUEST_OPERATIONS
			: [...NOTICE_OPERATIONS, ...REQUEST_OPERATIONS];
	const withAgenda = notices?.agenda === true;
	return {
		name: "reminder",
		description: [
			...(notices === undefined
				? []
				: [
						"set, list and cancel handle the reminders users ask for in this thread.",
						"set reminds the user, or the people they name, of something at a time: give `at` for a one-time reminder or `cron` for a recurring one, never both, both in JST.",
						"Weekdays are `1-5` in the cron's weekday field; holidays are not skipped.",
						"Set `destination` to `channel` only when the user asks to be reminded in the channel, and give `recipient_user_ids` only when the user asks to remind someone else.",
						...(withAgenda
							? [
									`With \`agenda: true\`, set instead posts the user's own calendar events of the day (and their due to-dos) to them on a recurring \`cron\` (default \`${DEFAULT_AGENDA_CRON}\`), skipping Japanese holidays; give no text, at or recipients then.`,
									"Setting an agenda again replaces the user's earlier one in this thread.",
								]
							: []),
						"list returns the thread's active reminders with their ids, whom each reminds and when each is sent next.",
						"cancel cancels one by its id from list or from reminders of <thread_state>; only who set it or an admin may.",
					]),
			notices === undefined
				? "pause_request and resume_request stop and restart the agent's own reminders about a request's unanswered questions and decisions."
				: "pause_request and resume_request are not for those reminders: they stop and restart the agent's own reminders about a request's unanswered questions and decisions.",
			"pause_request without `until` stops them, with `until` holds them until that date; resume_request restarts them.",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...operations],
					description:
						notices === undefined
							? "pause_request: stop or postpone the agent's reminders about a request; resume_request: restart them."
							: "set, list, cancel: the users' reminders; pause_request, resume_request: the agent's reminders about a request.",
				},
				...(notices === undefined
					? {}
					: {
							text: {
								type: "string",
								description: withAgenda
									? "For set: what to remind of, in the user's language. Required unless agenda is true."
									: "For set: what to remind of, in the user's language.",
							},
							at: {
								type: "string",
								description:
									"For set, a one-time reminder: ISO 8601 date and time in JST, e.g. 2026-12-11T17:00.",
							},
							cron: {
								type: "string",
								description: withAgenda
									? `For set, a recurring reminder or an agenda: five-field cron (minute hour day month weekday) in JST, e.g. \`0 17 * * 5\` for every Friday at 17:00. At least an hour apart. For an agenda, omit for ${DEFAULT_AGENDA_CRON}.`
									: "For set, a recurring reminder: five-field cron (minute hour day month weekday) in JST, e.g. `0 17 * * 5` for every Friday at 17:00. At least an hour apart.",
							},
							...(withAgenda
								? {
										agenda: {
											type: "boolean",
											description:
												"For set: true to post the user's own events of the day instead of a text, as a morning agenda.",
										},
									}
								: {}),
							destination: {
								type: "string",
								enum: ["thread", "channel"],
								description:
									"For set: where to post, `thread` (default), or `channel` only if the user asked for the channel.",
							},
							recipient_user_ids: {
								type: "array",
								items: { type: "string" },
								description:
									"For set: the chat user IDs of the people mentioned to remind, including the user only if they are to be reminded too. Omit to remind the user.",
							},
							id: {
								type: "integer",
								description: "For cancel: the reminder's ID.",
							},
						}),
				until: {
					type: "string",
					description:
						"For pause_request: YYYY-MM-DD or YYYY-MM-DDTHH:MM in JST to hold them until. Omit to stop them.",
				},
				issue_number: {
					...ISSUE_NUMBER_PROPERTY,
					description: `For pause_request and resume_request: ${ISSUE_NUMBER_PROPERTY.description}`,
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			const operation = operations.find((value) => value === input.operation);
			if (operation === undefined) {
				throw new ToolError(
					noticeWords(context.locale).unknownOperation(
						String(JSON.stringify(input.operation)),
						operations,
					),
				);
			}
			if (operation === "pause_request" || operation === "resume_request") {
				if (typeof requests === "string") {
					return { reply: requests };
				}
				return operation === "pause_request"
					? pauseRequestReminders(requests, input, context)
					: resumeRequestReminders(requests, input, context);
			}
			if (notices === undefined) {
				throw new Error(
					`the operation ${operation} is offered without the notices`,
				);
			}
			switch (operation) {
				case "set":
					return setReminder(
						{
							store: notices.store,
							scheduleNotice: notices.scheduleNotice,
							channel: notices.channel,
							...(withAgenda
								? { agenda: { cancelNotice: notices.cancelNotice } }
								: {}),
							now: notices.now,
						},
						input,
						context,
					);
				case "list":
					return listReminders(notices, context);
				case "cancel":
					return cancelReminder(notices, input.id, context);
			}
		},
	};
}
