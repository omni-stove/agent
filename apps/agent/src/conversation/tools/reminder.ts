import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
import { noticeWords } from "../../notices/messages";
import type { NoticeStore } from "../../notices/store";
import type { ConversationTool, UnattendedRun } from "../../types";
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
	MAX_ACTIVE_PROMPTS,
	MAX_PROMPT_LENGTH,
	type SetReminderInput,
	type SetReminderOutput,
	setReminder,
} from "./reminders";
import {
	type SendRelayDeps,
	type SendRelayInput,
	type SendRelayOutput,
	sendRelay,
} from "./send-relay";
import { ISSUE_NUMBER_PROPERTY } from "./thread-request";
import type { UnavailableToolOutput } from "./unavailable-tool";

/**
 * What `reminder` does. `set`, `list` and `cancel` act on the reminders users set in the thread; `send` delivers to
 * another channel at once; `pause_request` and `resume_request` act on the agent's own reminders about a request's
 * open questions and decisions.
 */
export type ReminderOperation =
	| "set"
	| "list"
	| "cancel"
	| "send"
	| "pause_request"
	| "resume_request";

const NOTICE_OPERATIONS: readonly ReminderOperation[] = [
	"set",
	"list",
	"cancel",
];
const RELAY_OPERATIONS: readonly ReminderOperation[] = ["send"];
const REQUEST_OPERATIONS: readonly ReminderOperation[] = [
	"pause_request",
	"resume_request",
];

/**
 * The input of `reminder`, as the model sends it. Which fields are read depends on `operation`: `set` reads those of
 * {@link SetReminderInput}; `list` reads nothing; `cancel` reads `id`; `send` reads those of {@link SendRelayInput};
 * `pause_request` reads `until` and `issue_number`; `resume_request` reads `issue_number`.
 */
export interface ReminderInput extends SetReminderInput, SendRelayInput {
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
	| SendRelayOutput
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
	/**
	 * Runs the thread's prompts, as `handleNotice` is given it; only while it is given does `set` take `prompt`. The
	 * tool itself never calls it.
	 */
	unattendedRun?: UnattendedRun;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/** What {@link reminderTool} needs. */
export interface ReminderToolDeps {
	/** Left out while the thread's reminders cannot be kept, which takes `set`, `list` and `cancel` away. */
	notices?: ReminderNoticeDeps;
	/** What `send` needs; left out, `send` is not offered. */
	relays?: SendRelayDeps;
	/**
	 * What `pause_request` and `resume_request` need, or, while they cannot be used in this turn (no request in the
	 * right state, the user has no GitHub link, ...), the reason to reply with, in the thread's language.
	 */
	requests: RequestRemindersDeps | string;
}

/**
 * Builds the conversation tool `reminder`, which takes what to do as `operation`:
 *
 * - `set` sets a reminder, a prompt run at a time, or a morning agenda (`setReminder`); anyone in the thread may.
 * - `list` lists the thread's active reminders (`listReminders`); anyone in the thread may.
 * - `cancel` cancels one by its ID (`cancelReminder`); only who set it and the agent's admins may.
 * - `send` delivers a text at once to the top level of another public channel, and records it so that its first
 *   reply can be told back to the thread (`sendRelay`); anyone in the thread may.
 * - `pause_request` stops, or with `until` postpones, the agent's own reminders about a request's open questions
 *   and decisions (`pauseRequestReminders`); only a registered user may.
 * - `resume_request` lifts that pause (`resumeRequestReminders`); only a registered user may.
 *
 * The input schema follows `deps`: without `deps.notices`, `operation` offers neither `set`, `list` nor `cancel`,
 * and without `deps.relays` not `send`, and no field only those read is shown; without an agenda, `agenda` is not
 * shown, and without `deps.notices.unattendedRun`, `prompt` is not. While `deps.requests` is a reason, `pause_request` and `resume_request` return it as `reply` and do
 * nothing, as the stand-in of a held-back tool does. Register it in the turn's `ToolRegistry`.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an operation not offered (the model can fix it), or as the operation refuses
 *   its input.
 * @feature reminder
 */
export function reminderTool(
	deps: ReminderToolDeps,
): ConversationTool<ReminderInput, ReminderOutput> {
	const { notices, relays, requests } = deps;
	const operations: readonly ReminderOperation[] = [
		...(notices === undefined ? [] : NOTICE_OPERATIONS),
		...(relays === undefined ? [] : RELAY_OPERATIONS),
		...REQUEST_OPERATIONS,
	];
	const withAgenda = notices?.agenda === true;
	const withPrompt = notices?.unattendedRun !== undefined;
	return {
		name: "reminder",
		description: [
			...(notices === undefined
				? []
				: [
						"set, list and cancel handle the reminders users ask for in this thread.",
						"set reminds the user, or the people they name, of something at a time: give `at` for a one-time reminder or `cron` for a recurring one, never both, both in JST.",
						"Weekdays are `1-5` in the cron's weekday field. Holidays are sent on unless `skip_holidays` is true: when the user says 平日, 営業日, weekdays or business days, also give `skip_holidays: true` with the cron so that nothing is sent on Japanese holidays.",
						"Set `destination` to `channel` only when the user asks to be reminded in the channel, and give `recipient_user_ids` only when the user asks to remind someone else.",
						...(withPrompt
							? [
									`When the user asks for something to be looked into or checked at a time (once or recurring) and told only when there is something to tell, give \`prompt\` instead of \`text\`: it runs then with the user's permissions and posts its result, or nothing when there is nothing to tell. Write the prompt to be read on its own later, without this conversation: the condition, what to look into and how to tell it, within ${MAX_PROMPT_LENGTH} characters. It only reads and posts here; it cannot write, book, change events or make requests. A thread runs at most ${MAX_ACTIVE_PROMPTS} prompts.`,
									"With `prompt`, give `recipient_user_ids` only for the people the user asks to mention; otherwise no one is mentioned.",
								]
							: []),
						...(withAgenda
							? [
									`With \`agenda: true\`, set instead posts the user's own calendar events of the day (and their due to-dos) to them on a recurring \`cron\` (default \`${DEFAULT_AGENDA_CRON}\`), skipping Japanese holidays; give no text, at or recipients then.`,
									"Setting an agenda again replaces the user's earlier one in this thread.",
								]
							: []),
						"list returns the thread's active reminders with their ids, whom each reminds and when each is sent next.",
						"cancel cancels one by its id from list or from reminders of <thread_state>; only who set it or an admin may.",
					]),
			...(relays === undefined
				? []
				: [
						"send posts `text` right now at the top level of another public channel `channel_id`, in the agent's name with who asked and a link to this thread, when the user asks to send or share something there.",
						"Write `text` from the thread's conclusion, give `channel_id` from the channel's mention in the post, and give `recipient_user_ids` only for the people the user asks to mention there.",
						"Private channels and DMs are refused. When someone replies to the delivered post, this thread is told.",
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
					description: [
						...(notices === undefined
							? []
							: ["set, list, cancel: the users' reminders;"]),
						...(relays === undefined
							? []
							: ["send: deliver to another channel now;"]),
						notices === undefined && relays === undefined
							? "pause_request: stop or postpone the agent's reminders about a request; resume_request: restart them."
							: "pause_request, resume_request: the agent's reminders about a request.",
					].join(" "),
				},
				...(notices === undefined && relays === undefined
					? {}
					: {
							text: {
								type: "string",
								description: [
									...(notices === undefined
										? []
										: [
												withAgenda
													? "For set: what to remind of, in the user's language. Required unless agenda is true."
													: "For set: what to remind of, in the user's language.",
											]),
									...(relays === undefined
										? []
										: [
												"For send: what to deliver, written from the thread's conclusion in the user's language.",
											]),
								].join(" "),
							},
							recipient_user_ids: {
								type: "array",
								items: { type: "string" },
								description: [
									...(notices === undefined
										? []
										: [
												"For set: the chat user IDs of the people mentioned to remind, including the user only if they are to be reminded too. Omit to remind the user.",
											]),
									...(relays === undefined
										? []
										: [
												"For send: the chat user IDs of the people to mention in the delivered post. Omit to mention no one.",
											]),
								].join(" "),
							},
						}),
				...(relays === undefined
					? {}
					: {
							channel_id: {
								type: "string",
								description:
									"For send: the ID of the channel to deliver to, from the channel's mention in the post.",
							},
						}),
				...(notices === undefined
					? {}
					: {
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
							skip_holidays: {
								type: "boolean",
								description:
									"For set with cron: true to send nothing on Japanese holidays, whenever the user says 平日, 営業日, weekdays or business days. Omit to send on holidays too.",
							},
							...(withPrompt
								? {
										prompt: {
											type: "string",
											description: `For set, instead of text: the prompt to run at the time with the user's permissions, posting its result only when there is something to tell. Self-contained (condition, what to look into, how to tell it), in the user's language, at most ${MAX_PROMPT_LENGTH} characters.`,
										},
									}
								: {}),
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
			if (operation === "send") {
				if (relays === undefined) {
					throw new Error("the operation send is offered without the relays");
				}
				return sendRelay(relays, input, context);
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
							prompts: withPrompt,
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
