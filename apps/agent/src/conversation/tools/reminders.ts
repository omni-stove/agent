import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
import type { Locale } from "../../i18n/locale";
import {
	firesMoreThanHourly,
	nextCronTime,
	parseCron,
} from "../../notices/cron";
import { noticeWords } from "../../notices/messages";
import { noticePayload } from "../../notices/notices";
import type {
	Notice,
	NoticeDestination,
	NoticeStore,
} from "../../notices/store";
import { jstLabel, parseJstTime } from "../../reminders/schedule";
import type { ConversationTool } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { ToolError } from "../errors";

// A reminder is posted as one chat message, together with a mention.
const MAX_TEXT_LENGTH = 1000;

/** The input of `set_reminder`, as the model sends it. Exactly one of `at` and `cron` is given. */
export interface SetReminderInput {
	/** What to remind of, in the user's words. */
	text: string;
	/** A one-time reminder's time: ISO 8601, JST unless an offset is given. */
	at?: string;
	/** A recurring reminder's five-field cron rule in JST, e.g. `0 17 * * 5`. */
	cron?: string;
	/** `thread` (the default), or `channel` only when the user asked to post to the channel. */
	destination?: NoticeDestination;
}

/** A reminder as the reminder tools return it to the model. */
export interface ReminderSummary {
	id: number;
	text: string;
	destination: NoticeDestination;
	/** The recurring rule, or `null` for a one-time reminder. */
	cron: string | null;
	/** When it is sent next, in JST in the thread's language (「2026年12月11日(金) 17:00」). */
	next_at: string;
	/** The chat user ID of who set it. */
	created_by: string;
}

/** What `set_reminder` returns to the model. */
export interface SetReminderOutput {
	/** The line to post to the thread, which tells when the reminder is sent (next). */
	reply: string;
	reminder: ReminderSummary;
}

/** What `list_reminders` returns to the model. */
export interface ListRemindersOutput {
	/** The lines to post to the thread. */
	reply: string;
	/** The thread's active reminders, the soonest first. */
	reminders: ReminderSummary[];
}

/** The input of `cancel_reminder`, as the model sends it. */
export interface CancelReminderInput {
	/** The reminder's ID, as `list_reminders` or `set_reminder` gave it. */
	id: number;
}

/** What `cancel_reminder` returns to the model. */
export interface CancelReminderOutput {
	/** The line to post to the thread. */
	reply: string;
	id: number;
}

/**
 * Builds the conversation tool `set_reminder`, with which a user asks to be reminded of something in the thread, or
 * at the top level of the thread's channel, once at a time or on a recurring rule.
 *
 * The model passes times in JST: a one-time reminder's as ISO 8601, a recurring one's as a five-field cron rule
 * (「毎週金曜17時」 is `0 17 * * 5`, 「平日9時」 `0 9 * * 1-5`; holidays are not skipped). A time already passed, a
 * rule that fires more than once an hour or never, and the channel when the thread's channel is not bound are
 * refused. The reminder is recorded in `notices` and its first send scheduled with a `NOTICE_KIND` payload, which
 * `handleNotice` handles. Anyone in the thread may call it. Register it in the turn's `ToolRegistry`.
 *
 * @param deps `store` holds the thread's reminders; `scheduleNotice` is `ThreadSessionDeps.scheduleNotice`;
 *   `channel` is the thread's channel while it is bound to a repo, else `null`; `now` (Unix epoch milliseconds)
 *   defaults to `Date.now`.
 * @returns A tool whose reply tells when the reminder is sent (next), in the thread's language.
 * @throws {ToolError} From `run`, when the input is refused as above, or is empty or unreadable.
 */
export function setReminderTool(deps: {
	store: NoticeStore;
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	channel: ChatChannel | null;
	now?: () => number;
}): ConversationTool<SetReminderInput, SetReminderOutput> {
	const now = deps.now ?? Date.now;
	return {
		name: "set_reminder",
		description: [
			"Remind the user of something at a time, once or recurring. Give `at` for a one-time reminder or `cron` for",
			"a recurring one, never both, both in JST. Weekdays are `1-5` in the cron's weekday field; holidays are not",
			"skipped. Set `destination` to `channel` only when the user asks to be reminded in the channel. Tell the user",
			"the reply, which says when it is sent next.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				text: {
					type: "string",
					description: "What to remind of, in the user's language.",
				},
				at: {
					type: "string",
					description:
						"For a one-time reminder: ISO 8601 date and time in JST, e.g. 2026-12-11T17:00.",
				},
				cron: {
					type: "string",
					description:
						"For a recurring reminder: five-field cron (minute hour day month weekday) in JST, e.g. `0 17 * * 5` for every Friday at 17:00. At least an hour apart.",
				},
				destination: {
					type: "string",
					enum: ["thread", "channel"],
					description:
						"Where to post: `thread` (default), or `channel` only if the user asked for the channel.",
				},
			},
			required: ["text"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale } = context;
			const words = noticeWords(locale);
			const text = typeof input.text === "string" ? input.text.trim() : "";
			if (text === "") {
				throw new ToolError(words.emptyText);
			}
			if (text.length > MAX_TEXT_LENGTH) {
				throw new ToolError(words.textTooLong(MAX_TEXT_LENGTH));
			}
			const destination = readDestination(input.destination, locale);
			if (destination === "channel" && deps.channel === null) {
				throw new ToolError(words.unboundChannel);
			}
			const at = given(input.at);
			const cron = given(input.cron);
			if (at === null && cron === null) {
				throw new ToolError(words.whenMissing);
			}
			if (at !== null && cron !== null) {
				throw new ToolError(words.whenTwice);
			}
			const current = now();
			let nextAt: number;
			let rule: string | null = null;
			if (at !== null) {
				const time = parseJstTime(at);
				if (time === null) {
					throw new ToolError(words.unreadableAt(JSON.stringify(at)));
				}
				if (time <= current) {
					throw new ToolError(words.atPassed(jstLabel(time, locale)));
				}
				nextAt = time;
			} else {
				rule = (cron ?? "").replace(/\s+/g, " ");
				const parsed = parseCron(rule);
				if (parsed === null) {
					throw new ToolError(words.unreadableRule(JSON.stringify(rule)));
				}
				if (firesMoreThanHourly(parsed)) {
					throw new ToolError(words.tooFrequent(JSON.stringify(rule)));
				}
				const first = nextCronTime(parsed, current);
				if (first === null) {
					throw new ToolError(words.neverDue(JSON.stringify(rule)));
				}
				nextAt = first;
			}
			const notice = deps.store.create({
				createdBy: context.user,
				text,
				destination,
				onceAt: rule === null ? nextAt : null,
				rule,
				nextAt,
			});
			let scheduleId: string;
			try {
				scheduleId = await deps.scheduleNotice(
					new Date(nextAt),
					noticePayload(notice.id),
				);
			} catch (error) {
				deps.store.remove(notice.id);
				throw error;
			}
			deps.store.scheduled(notice.id, nextAt, scheduleId);
			const label = jstLabel(nextAt, locale);
			const where = words.where(destination);
			return {
				reply:
					rule === null
						? words.setOnce(notice.id, label, where)
						: words.setRecurring(notice.id, rule, label, where),
				reminder: summary({ ...notice, nextAt }, locale),
			};
		},
	};
}

/**
 * Builds the conversation tool `list_reminders`, which lists the thread's reminders that are not cancelled and have
 * a time left to send, the soonest first, each with when it is sent next. Anyone in the thread may call it.
 * Register it in the turn's `ToolRegistry`.
 *
 * @param deps `store` holds the thread's reminders.
 */
export function listRemindersTool(deps: {
	store: NoticeStore;
}): ConversationTool<Record<string, never>, ListRemindersOutput> {
	return {
		name: "list_reminders",
		description:
			"List the thread's active reminders with their IDs and when each is sent next.",
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const { locale } = context;
			const words = noticeWords(locale);
			const reminders = deps.store
				.active()
				.map((notice) => summary(notice, locale));
			if (reminders.length === 0) {
				return { reply: words.noneActive, reminders };
			}
			return {
				reply: [
					words.listed(reminders.length),
					...reminders.map((reminder) =>
						words.listLine(
							reminder.id,
							reminder.text,
							reminder.next_at,
							reminder.cron,
							words.where(reminder.destination),
						),
					),
				].join("\n"),
				reminders,
			};
		},
	};
}

/**
 * Builds the conversation tool `cancel_reminder`, which cancels one of the thread's active reminders by its ID, so
 * that it is not sent again; a schedule that fires anyway sends nothing. Only who set it and the agent's admins may
 * cancel it. Register it in the turn's `ToolRegistry`.
 *
 * @param deps `store` holds the thread's reminders; `cancelNotice` is `ThreadSessionDeps.cancelNotice`; `admins`
 *   tells the agent's admins.
 * @throws {ToolError} From `run`, when the ID is not one of the thread's active reminders, or the user neither set
 *   it nor is an admin.
 */
export function cancelReminderTool(deps: {
	store: NoticeStore;
	cancelNotice: (scheduleId: string) => Promise<boolean>;
	admins: AdminCheck;
}): ConversationTool<CancelReminderInput, CancelReminderOutput> {
	return {
		name: "cancel_reminder",
		description:
			"Cancel one of the thread's reminders by the ID list_reminders or set_reminder gave. Only who set it or an admin may.",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "integer", description: "The reminder's ID." },
			},
			required: ["id"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = noticeWords(context.locale);
			const id: unknown = input.id;
			if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
				throw new ToolError(words.unreadableId(JSON.stringify(id)));
			}
			const notice = deps.store.get(id);
			if (
				notice === null ||
				notice.cancelledAt !== null ||
				notice.nextAt === null
			) {
				throw new ToolError(words.notFound(id));
			}
			const own =
				notice.createdBy.platform === context.user.platform &&
				notice.createdBy.userId === context.user.userId;
			if (!own && !(await deps.admins(context.user))) {
				throw new ToolError(words.notAllowed(id));
			}
			const cancelled = deps.store.cancel(id);
			if (cancelled === null) {
				throw new ToolError(words.notFound(id));
			}
			if (cancelled.scheduleId !== null) {
				try {
					await deps.cancelNotice(cancelled.scheduleId);
				} catch (error) {
					// The reminder is cancelled in `notices` already, and the handler drops a cancelled one when its
					// schedule fires, so a schedule left behind posts nothing.
					console.error(
						`could not cancel the schedule ${cancelled.scheduleId} of reminder ${id}`,
						error,
					);
				}
			}
			return { reply: words.cancelled(id, cancelled.text), id };
		},
	};
}

/** Returns the trimmed `value` the model gave, or `null` when it gave none (missing, `null` or blank). */
function given(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function readDestination(value: unknown, locale: Locale): NoticeDestination {
	if (value === undefined || value === null || value === "thread") {
		return "thread";
	}
	if (value === "channel") {
		return "channel";
	}
	throw new ToolError(
		noticeWords(locale).unknownDestination(JSON.stringify(value)),
	);
}

function summary(notice: Notice, locale: Locale): ReminderSummary {
	return {
		id: notice.id,
		text: notice.text,
		destination: notice.destination,
		cron: notice.rule,
		next_at: notice.nextAt === null ? "" : jstLabel(notice.nextAt, locale),
		created_by: notice.createdBy.userId,
	};
}
