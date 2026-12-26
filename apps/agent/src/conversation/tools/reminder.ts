import type { NoticePayload } from "../../agents/thread-session";
import { MAX_HISTORY_CHANNELS } from "../../channel-history/types";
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
	DEFAULT_WEEKLY_REPORT_CRON,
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
	/** `true` while an agenda's meeting prep can be shown to its owner alone (Slack); only then does `set` take `meeting_prep`. */
	meetingPrep?: boolean;
	/** `true` while the thread's weekly reports can be drafted when due; only then does `set` take `weekly_report`. */
	weeklyReports?: boolean;
	/** The thread's channel, whose posts a weekly report draft reads when no channel is named. */
	home?: ChatChannel;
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
 * - `set` sets a reminder, a prompt run at a time, a morning agenda (with or without the prep of its meetings), or a
 *   weekly report draft (`setReminder`); anyone in the thread may.
 * - `list` lists the thread's active reminders (`listReminders`); anyone in the thread may.
 * - `cancel` cancels one by its ID (`cancelReminder`); only who set it and the agent's admins may.
 *
 * The input schema follows `deps`: without an agenda, `agenda` is not shown, nor `meeting_prep` without
 * `deps.meetingPrep`; without `deps.unattendedRun`, `prompt` is not; without `deps.weeklyReports`, `weekly_report` and
 * `channel_ids` are not. Register it in the turn's `ToolRegistry`.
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
	const withPrep = withAgenda && deps.meetingPrep === true;
	const withPrompt = deps.unattendedRun !== undefined;
	const withWeekly = deps.weeklyReports === true;
	return {
		name: "reminder",
		description: [
			"set, list and cancel handle the reminders users ask for in this thread.",
			"set reminds the user, or the people they name, of something at a time: give `at` for a one-time reminder or `cron` for a recurring one, never both.",
			...(withPrompt
				? [
						`When the user asks for something to be looked into or checked at a time (once or recurring) and told only when there is something to tell, give \`prompt\` instead of \`text\`: it runs then with the user's permissions and only reads and posts here. A thread runs at most ${MAX_ACTIVE_PROMPTS} prompts.`,
						"With `prompt`, give `recipient_user_ids` only for the people the user asks to mention; otherwise no one is mentioned.",
					]
				: []),
			...(withAgenda
				? [
						`With \`agenda: true\`, set instead posts the user's own calendar events of the day (and their due to-dos) to them on a recurring \`cron\`, skipping Japanese holidays; give no text, at or recipients then.`,
						"Setting an agenda again replaces the user's earlier one in this thread.",
					]
				: []),
			...(withPrep
				? [
						"Give `meeting_prep: true` with the agenda only when the user asks for meeting prep notes (前回の決定事項や残りの TODO) with it: meetings that have minutes of their last occurrence get a button that shows the prep to the user alone.",
					]
				: []),
			...(withWeekly
				? [
						`With \`weekly_report: true\`, set instead posts to this thread, mentioning the user, a draft of their weekly report written from the week before each send (their calendar, completed to-dos, merged pull requests and their posts in channels), holidays included, on a recurring \`cron\` (omit for ${DEFAULT_WEEKLY_REPORT_CRON}); give no text, prompt, at or recipients then. Set it only when the user asks for the draft to be written; to be reminded to write it themself, set a text reminder instead.`,
						`\`channel_ids\` names the channels whose posts it reads, at most ${MAX_HISTORY_CHANNELS}; omit for this channel. Setting one again replaces the user's earlier one in this thread.`,
					]
				: []),
			"list returns the thread's active reminders with their ids, whom each reminds and when each is sent next.",
			"cancel cancels one by its id from list or from reminders of <thread_state>; only who set it or an admin may.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
				},
				text: {
					type: "string",
					description:
						withAgenda || withWeekly
							? `For set: what to remind of, in the user's language. Required unless ${[...(withAgenda ? ["agenda"] : []), ...(withWeekly ? ["weekly_report"] : [])].join(" or ")} is true.`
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
						"For set, a one-time reminder: ISO 8601 date and time in the user's time zone, e.g. 2026-12-11T17:00.",
				},
				cron: {
					type: "string",
					description: withAgenda
						? `For set, a recurring reminder or an agenda: five-field cron (minute hour day month weekday) in the user's time zone, e.g. \`0 17 * * 5\` for every Friday at 17:00. At least an hour apart. For an agenda, omit for ${DEFAULT_AGENDA_CRON} unless the user names a time or days.`
						: "For set, a recurring reminder: five-field cron (minute hour day month weekday) in the user's time zone, e.g. `0 17 * * 5` for every Friday at 17:00. At least an hour apart.",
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
								description: `For set, instead of text: the prompt to run at the time, to be read without this conversation: the condition, what to look into and how to tell it, in the user's language, at most ${MAX_PROMPT_LENGTH} characters.`,
							},
						}
					: {}),
				...(withAgenda
					? {
							agenda: {
								type: "boolean",
								description:
									"For set: true to set the morning agenda instead of a text.",
							},
						}
					: {}),
				...(withPrep
					? {
							meeting_prep: {
								type: "boolean",
								description:
									"For set with agenda: true to add meeting prep buttons, only when the user asks for them.",
							},
						}
					: {}),
				...(withWeekly
					? {
							weekly_report: {
								type: "boolean",
								description:
									"For set: true to post a draft of the user's weekly report instead of a text.",
							},
							channel_ids: {
								type: "array",
								items: { type: "string" },
								description: `For set with weekly_report: the channels (ID, mention or name) whose posts by the user it reads, at most ${MAX_HISTORY_CHANNELS}. Omit for this channel.`,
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
							meetingPrep: withPrep,
							...(withWeekly
								? { weeklyReport: { cancelNotice: deps.cancelNotice } }
								: {}),
							...(deps.home === undefined ? {} : { home: deps.home }),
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
