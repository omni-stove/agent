import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
import { noticeWords } from "../../notices/messages";
import type { NoticeStore } from "../../notices/store";
import type { ConversationTool, UnattendedRun } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { ToolError } from "../errors";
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

/** What `reminder` does with the reminders users set in the thread. */
export type ReminderOperation = "set" | "list" | "cancel";

const OPERATIONS: readonly ReminderOperation[] = ["set", "list", "cancel"];

/**
 * The input of `reminder`, as the model sends it. Which fields are read depends on `operation`: `set` reads those of
 * {@link SetReminderInput}; `list` reads nothing; `cancel` reads `id`.
 */
export interface ReminderInput extends SetReminderInput {
	operation: ReminderOperation;
	/** For `cancel`: the reminder's ID. */
	id?: number;
}

/** What `reminder` returns to the model: the output of its operation. */
export type ReminderOutput =
	| SetReminderOutput
	| ListRemindersOutput
	| CancelReminderOutput;

/** What {@link reminderTool} needs. */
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

/**
 * Builds the conversation tool `reminder`, which takes what to do with the thread's reminders as `operation`:
 *
 * - `set` sets a reminder, a prompt run at a time, or a morning agenda (`setReminder`); anyone in the thread may.
 * - `list` lists the thread's active reminders (`listReminders`); anyone in the thread may.
 * - `cancel` cancels one by its ID (`cancelReminder`); only who set it and the agent's admins may.
 *
 * The input schema follows `deps`: without an agenda, `agenda` is not shown, and without `deps.unattendedRun`,
 * `prompt` is not. Register it in the turn's `ToolRegistry`.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`, for an unknown operation (the model can fix it), or as the operation refuses its
 *   input.
 * @feature reminder
 */
export function reminderTool(
	deps: ReminderNoticeDeps,
): ConversationTool<ReminderInput, ReminderOutput> {
	const withAgenda = deps.agenda;
	const withPrompt = deps.unattendedRun !== undefined;
	return {
		name: "reminder",
		description: [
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
			"These are not the agent's own reminders about a request's unanswered questions and decisions.",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"set: set a reminder; list: list the thread's reminders; cancel: cancel one.",
				},
				text: {
					type: "string",
					description: withAgenda
						? "For set: what to remind of, in the user's language. Required unless agenda is true."
						: "For set: what to remind of, in the user's language.",
				},
				recipient_user_ids: {
					type: "array",
					items: { type: "string" },
					description:
						"For set: the chat user IDs of the people mentioned to remind, including the user only if they are to be reminded too. Omit to remind the user.",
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
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "set":
					return setReminder(
						{
							store: deps.store,
							scheduleNotice: deps.scheduleNotice,
							channel: deps.channel,
							...(withAgenda
								? { agenda: { cancelNotice: deps.cancelNotice } }
								: {}),
							prompts: withPrompt,
							now: deps.now,
						},
						input,
						context,
					);
				case "list":
					return listReminders(deps, context);
				case "cancel":
					return cancelReminder(deps, input.id, context);
				default:
					throw new ToolError(
						noticeWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}
