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
import { mention } from "../../questions/card";
import { jstLabel, parseJstTime } from "../../reminders/schedule";
import type { ChatUser, ConversationTool } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { isPlatformId, mentionedUserId } from "../../users/registry";
import { ToolError } from "../errors";

// A reminder is posted as one chat message, together with a mention.
const MAX_TEXT_LENGTH = 1000;
// Each recipient costs one free/busy call every time the reminder is due.
export const MAX_RECIPIENTS = 20;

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
	/** The chat user IDs of whom to remind; left out or empty, the user who asked. */
	recipient_user_ids?: string[];
}

/** A reminder as the reminder tools return it to the model. */
export interface ReminderSummary {
	id: number;
	/** `daily_agenda` for a morning agenda (`set_daily_agenda`), which posts the day's events instead of a text. */
	kind: "reminder" | "daily_agenda";
	/** What it reminds of; for a morning agenda, its name in the thread's language. */
	text: string;
	destination: NoticeDestination;
	/** The recurring rule, or `null` for a one-time reminder. */
	cron: string | null;
	/** When it is sent next, in JST in the thread's language (「2026年12月11日(金) 17:00」). */
	next_at: string;
	/** The chat user ID of who set it. */
	created_by: string;
	/** The chat user IDs of whom it mentions. */
	recipients: string[];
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
	/** The reminder's ID, as `reminders` in the turn's `<thread_state>` shows it. */
	id: number;
}

/** What `cancel_reminder` returns to the model. */
export interface CancelReminderOutput {
	/** The line to post to the thread. */
	reply: string;
	id: number;
}

/**
 * Builds the conversation tool `set_reminder`, with which a user asks for themself or the people they name to be
 * reminded of something in the thread, or at the top level of the thread's channel, once at a time or on a recurring
 * rule. The people named are taken on the user's platform; who set it is not added to them unless named too.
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
 * @throws {ToolError} From `run`, when the input is refused as above, is empty or unreadable, or names more than
 *   {@link MAX_RECIPIENTS} people.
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
			"Remind the user, or the people they name, of something at a time, once or recurring. Give `at` for a one-time",
			"reminder or `cron` for a recurring one, never both, both in JST. Weekdays are `1-5` in the cron's weekday",
			"field; holidays are not skipped. Set `destination` to `channel` only when the user asks to be reminded in the",
			"channel. Give `recipient_user_ids` only when the user asks to remind someone else. Tell the user the reply,",
			"which says when it is sent next.",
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
				recipient_user_ids: {
					type: "array",
					items: { type: "string" },
					description:
						"The chat user IDs of the people mentioned to remind, including the user only if they are to be reminded too. Omit to remind the user.",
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
				throw new ToolError(words.unboundChannel, { final: true });
			}
			const recipients = readRecipients(
				context.user,
				input.recipient_user_ids,
				locale,
			);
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
				recipients,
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
			const to = onlyRequester(notice, context.user) ? null : mentions(notice);
			return {
				reply:
					rule === null
						? words.setOnce(notice.id, label, where, to)
						: words.setRecurring(notice.id, rule, label, where, to),
				reminder: summary({ ...notice, nextAt }, locale),
			};
		},
	};
}

/**
 * Builds the conversation tool `list_reminders`, which lists the thread's reminders that are not cancelled and have
 * a time left to send, the soonest first, each with whom it mentions and when it is sent next. Anyone in the thread
 * may call it.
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
			"List the thread's active reminders with their IDs, whom each reminds and when each is sent next, when the user asks for the list.",
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const { locale } = context;
			const words = noticeWords(locale);
			const notices = deps.store.active();
			const reminders = notices.map((notice) => summary(notice, locale));
			if (reminders.length === 0) {
				return { reply: words.noneActive, reminders };
			}
			return {
				reply: [
					words.listed(reminders.length),
					...notices.map((notice) =>
						words.listLine(
							notice.id,
							shownText(notice, locale),
							nextAtLabel(notice, locale),
							notice.rule,
							words.where(notice.destination),
							mentions(notice),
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
			"Cancel one of the thread's reminders by its id in reminders of <thread_state>. Only who set it or an admin may. Not for the reminders about a request's open questions and decisions: those go to pause_request_reminders.",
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
				throw new ToolError(words.notFound(id), { final: true });
			}
			const own =
				notice.createdBy.platform === context.user.platform &&
				notice.createdBy.userId === context.user.userId;
			if (!own && !(await deps.admins(context.user))) {
				throw new ToolError(words.notAllowed(id), { final: true });
			}
			const cancelled = deps.store.cancel(id);
			if (cancelled === null) {
				throw new ToolError(words.notFound(id), { final: true });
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
			return {
				reply: words.cancelled(id, shownText(cancelled, context.locale)),
				id,
			};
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

/**
 * Reads the destination the model gave: left out or `thread` is the thread, `channel` the channel.
 *
 * @throws {ToolError} For anything else.
 */
export function readDestination(
	value: unknown,
	locale: Locale,
): NoticeDestination {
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

/**
 * Reads the chat user IDs (or mentions) the model gave as the people to remind, on `requester`'s platform, without
 * repeats; none given means `requester`.
 */
function readRecipients(
	requester: ChatUser,
	value: unknown,
	locale: Locale,
): ChatUser[] {
	const words = noticeWords(locale);
	if (value === undefined || value === null) {
		return [requester];
	}
	if (!Array.isArray(value)) {
		throw new ToolError(words.recipientInvalid(JSON.stringify(value)));
	}
	const seen = new Set<string>();
	const recipients: ChatUser[] = [];
	for (const raw of value) {
		const userId = mentionedUserId(requester.platform, raw);
		if (!isPlatformId(userId)) {
			throw new ToolError(words.recipientInvalid(JSON.stringify(raw)));
		}
		if (!seen.has(userId)) {
			seen.add(userId);
			recipients.push({ platform: requester.platform, userId });
		}
	}
	if (recipients.length > MAX_RECIPIENTS) {
		throw new ToolError(words.tooManyRecipients(MAX_RECIPIENTS));
	}
	return recipients.length === 0 ? [requester] : recipients;
}

function onlyRequester(notice: Notice, requester: ChatUser): boolean {
	const [only, ...rest] = notice.recipients;
	return (
		rest.length === 0 &&
		only?.platform === requester.platform &&
		only.userId === requester.userId
	);
}

function mentions(notice: Notice): string {
	return notice.recipients.map(mention).join(" ");
}

function nextAtLabel(notice: Notice, locale: Locale): string {
	return notice.nextAt === null ? "" : jstLabel(notice.nextAt, locale);
}

/** What a reminder is listed as: its text, or for a morning agenda its name in `locale` (「朝の予定まとめ」). */
export function shownText(notice: Notice, locale: Locale): string {
	return notice.content === "agenda"
		? noticeWords(locale).agendaName
		: notice.text;
}

function summary(notice: Notice, locale: Locale): ReminderSummary {
	return {
		id: notice.id,
		kind: notice.content === "agenda" ? "daily_agenda" : "reminder",
		text: shownText(notice, locale),
		destination: notice.destination,
		cron: notice.rule,
		next_at: nextAtLabel(notice, locale),
		created_by: notice.createdBy.userId,
		recipients: notice.recipients.map((user) => user.userId),
	};
}
