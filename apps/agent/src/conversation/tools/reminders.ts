import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
import type { Locale } from "../../i18n/locale";
import {
	firesMoreThanHourly,
	nextCronTime,
	parseCron,
} from "../../notices/cron";
import { noticeWords } from "../../notices/messages";
import { nextBusinessCronTime, noticePayload } from "../../notices/notices";
import type {
	Notice,
	NoticeDestination,
	NoticeStore,
} from "../../notices/store";
import { mention } from "../../questions/card";
import { parseTime, timeLabel } from "../../reminders/schedule";
import type { ChatUser, ToolContext } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { isPlatformId, mentionedUserId } from "../../users/registry";
import { ToolError } from "../errors";

// A reminder is posted as one chat message, together with a mention.
const MAX_TEXT_LENGTH = 1000;
// Each recipient costs one free/busy call every time the reminder is due.
export const MAX_RECIPIENTS = 20;
// A prompt is handed whole to an unattended run each time, so its length is its cost every time it runs.
export const MAX_PROMPT_LENGTH = 4000;
// Every running prompt is a model run on each of its times, paid for with no one watching.
export const MAX_ACTIVE_PROMPTS = 5;
// How much of a prompt the replies and the list show; the model gets it whole.
const PROMPT_SUMMARY_LENGTH = 60;

/** The rule of a morning agenda when the user names no time or days: 8:30 on weekdays. */
export const DEFAULT_AGENDA_CRON = "30 8 * * 1-5";

/**
 * The input of the `reminder` tool's `set`, as the model sends it. For a reminder, `text` and exactly one of `at` and `cron` are
 * given; for a prompt, `prompt` instead of `text`; for a morning agenda (`agenda`), neither `text` nor `at` nor
 * `recipient_user_ids`, and `cron` only when the user names a time or days.
 */
export interface SetReminderInput {
	/** What to remind of, in the user's words; not for an agenda or a prompt. */
	text?: string;
	/**
	 * What to run at the time instead of posting a text, written to be read on its own: the condition, what to look
	 * into and how to tell it.
	 */
	prompt?: string;
	/** For a `cron`: `true` to send nothing on Japanese days off, as for 「平日」 or 「営業日」. */
	skip_holidays?: boolean;
	/** A one-time reminder's time: ISO 8601, in the user's time zone unless an offset is given. */
	at?: string;
	/** A recurring reminder's five-field cron rule in the user's time zone, e.g. `0 17 * * 5`; an agenda's defaults to {@link DEFAULT_AGENDA_CRON}. */
	cron?: string;
	/** `true` to post the user's own events of the day (and their due to-dos) instead of a text. */
	agenda?: boolean;
	/** `thread` (the default), or `channel` only when the user asked to post to the channel. */
	destination?: NoticeDestination;
	/** The chat user IDs of whom to remind; left out or empty, the user who asked. */
	recipient_user_ids?: string[];
}

/** A reminder as the `reminder` tool returns it to the model. */
export interface ReminderSummary {
	id: number;
	/**
	 * `daily_agenda` for a morning agenda (`set` with `agenda`), which posts the day's events instead of a text;
	 * `prompt` for one that runs a prompt (`set` with `prompt`).
	 */
	kind: "reminder" | "daily_agenda" | "prompt";
	/** What it reminds of; for a morning agenda, its name in the thread's language; for a prompt, its start. */
	text: string;
	/** For a prompt: the whole prompt. */
	prompt?: string;
	destination: NoticeDestination;
	/** The recurring rule, or `null` for a one-time reminder. */
	cron: string | null;
	/** `true` when nothing is sent on Japanese days off. */
	skip_holidays: boolean;
	/** When it is sent next, in the time zone it was set in, in the thread's language (「2026年12月11日(金) 17:00」). */
	next_at: string;
	/** The chat user ID of who set it. */
	created_by: string;
	/** The chat user IDs of whom it mentions. */
	recipients: string[];
}

/** What the `reminder` tool's `set` returns to the model. */
export interface SetReminderOutput {
	/** The line to post to the thread, which tells when the reminder is sent (next). */
	reply: string;
	reminder: ReminderSummary;
	/** For an agenda: the IDs of the user's earlier agendas in the thread that it replaced, now cancelled. */
	replaced?: number[];
}

/** What the `reminder` tool's `list` returns to the model. */
export interface ListRemindersOutput {
	/** The lines to post to the thread. */
	reply: string;
	/** The thread's active reminders, the soonest first. */
	reminders: ReminderSummary[];
}

/** What the `reminder` tool's `cancel` returns to the model. */
export interface CancelReminderOutput {
	/** The line to post to the thread. */
	reply: string;
	id: number;
}

/** What {@link setReminder} needs. */
export interface SetReminderDeps {
	/** Holds the thread's reminders. */
	store: NoticeStore;
	/** `ThreadSessionDeps.scheduleNotice`. */
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	/** The thread's channel while it is bound to a repo, else `null`. */
	channel: ChatChannel | null;
	/**
	 * Given while the user's calendar can be read for the morning agendas (`ConversationDeps.calendarAgenda`), with
	 * `cancelNotice` (`ThreadSessionDeps.cancelNotice`) that cancels the schedule of an agenda it replaces.
	 */
	agenda?: { cancelNotice: (scheduleId: string) => Promise<boolean> };
	/** `true` while the thread's prompts can be run (`handleNotice` is given a runner); else a prompt is refused. */
	prompts?: boolean;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/** The part of the turn's `ToolContext` the reminder operations read. */
export type ReminderContext = Pick<ToolContext, "user" | "locale" | "timeZone">;

/**
 * Sets a reminder, with which a user asks for themself or the people they name to be reminded of something in the
 * thread, or at the top level of the thread's channel, once at a time or on a recurring rule. The people named are
 * taken on the user's platform; who set it is not added to them unless named too. The `set` operation of the
 * `reminder` tool runs it; anyone in the thread may.
 *
 * The model passes times in the user's time zone, which is kept with the reminder so that its rule stays in it: a one-time reminder's as ISO 8601, a recurring one's as a five-field cron rule
 * (「毎週金曜17時」 is `0 17 * * 5`, 「平日9時」 `0 9 * * 1-5`). Holidays are not skipped unless `skip_holidays` is
 * `true`, which the model sets for 「平日」 and 「営業日」 and which only a `cron` takes: then nothing is sent on a
 * Japanese day off and each send, the first included, falls on a day that is not one (`nextBusinessCronTime`), as
 * the reply and `list` say. A time already passed, a rule that fires more than once an hour or never, and the channel
 * when the thread's channel is not bound are refused. The reminder is recorded in `notices` and its first send
 * scheduled with a `NOTICE_KIND` payload, which `handleNotice` handles.
 *
 * With `deps.prompts` and `input.prompt`, it sets a prompt instead of a text, once (`at`) or recurring (`cron`): at
 * each time `handleNotice` runs it with what who set it may read, and posts what it finds only when there is
 * something to tell, mentioning only the people named. The prompt is at most {@link MAX_PROMPT_LENGTH} characters, and
 * a thread runs at most {@link MAX_ACTIVE_PROMPTS} at a time. The reply says what it runs (the start of the prompt),
 * its number and next run, that it reads as who set it, and that nothing is posted when there is nothing to tell.
 * Without `deps.prompts`, `input.prompt` is ignored.
 *
 * With `deps.agenda` and `input.agenda` `true` it sets a morning agenda instead: a recurring notice (`content`
 * `agenda`) whose only recipient is the user, which posts that day's events of their own Google Calendar (and their
 * due to-dos) instead of a text. It takes no text, no one-time time and no one else; its rule is `cron`, or
 * {@link DEFAULT_AGENDA_CRON} when left out, and each send, the first included, falls on a day that is not a Japanese
 * day off (`nextBusinessCronTime`). A user who sets one again in the same thread replaces their earlier agenda: the
 * new one is made first, then the earlier ones are cancelled, so that a failure leaves the earlier one in place.
 * Without `deps.agenda`, an agenda is refused.
 *
 * @returns The reply that tells when it is sent (next) in the thread's language, and for an agenda which earlier ones
 *   it replaced; and the reminder as the model sees it.
 * @throws {ToolError} When the input is refused as above, is empty or unreadable, has both a text and a prompt, has a
 *   text longer than {@link MAX_TEXT_LENGTH} characters, gives `skip_holidays` without `cron`, or names more than
 *   {@link MAX_RECIPIENTS} people.
 * @feature reminder
 */
export async function setReminder(
	deps: SetReminderDeps,
	input: SetReminderInput,
	context: ReminderContext,
): Promise<SetReminderOutput> {
	const now = deps.now ?? Date.now;
	const { locale, timeZone } = context;
	const words = noticeWords(locale);
	if (input.agenda === true) {
		if (deps.agenda === undefined) {
			throw new ToolError(words.agendaUnavailable, { final: true });
		}
		return setAgenda(
			{ ...deps, cancelNotice: deps.agenda.cancelNotice, now },
			input,
			context,
		);
	}
	const text = given(input.text);
	const prompt = deps.prompts === true ? given(input.prompt) : null;
	if (text !== null && prompt !== null) {
		throw new ToolError(words.textAndPrompt);
	}
	const body = prompt ?? text;
	if (body === null) {
		throw new ToolError(words.emptyText);
	}
	if (prompt !== null) {
		if (prompt.length > MAX_PROMPT_LENGTH) {
			throw new ToolError(words.promptTooLong(MAX_PROMPT_LENGTH));
		}
	} else if (body.length > MAX_TEXT_LENGTH) {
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
		prompt === null ? [context.user] : [],
	);
	const at = given(input.at);
	const cron = given(input.cron);
	if (at === null && cron === null) {
		throw new ToolError(words.whenMissing);
	}
	if (at !== null && cron !== null) {
		throw new ToolError(words.whenTwice);
	}
	const skipHolidays = input.skip_holidays === true;
	if (skipHolidays && cron === null) {
		throw new ToolError(words.holidaysNeedCron);
	}
	if (prompt !== null && deps.store.activePrompts() >= MAX_ACTIVE_PROMPTS) {
		throw new ToolError(words.tooManyPrompts(MAX_ACTIVE_PROMPTS), {
			final: true,
		});
	}
	const current = now();
	let nextAt: number;
	let rule: string | null = null;
	if (at !== null) {
		const time = parseTime(at, timeZone);
		if (time === null) {
			throw new ToolError(words.unreadableAt(JSON.stringify(at)));
		}
		if (time <= current) {
			throw new ToolError(words.atPassed(timeLabel(time, locale, timeZone)));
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
		const first = skipHolidays
			? nextBusinessCronTime(parsed, current, timeZone)
			: nextCronTime(parsed, current, timeZone);
		if (first === null) {
			throw new ToolError(words.neverDue(JSON.stringify(rule)));
		}
		nextAt = first;
	}
	const notice = deps.store.create({
		createdBy: context.user,
		recipients,
		text: body,
		content: prompt === null ? "text" : "prompt",
		destination,
		onceAt: rule === null ? nextAt : null,
		rule,
		timeZone,
		nextAt,
		skipHolidays,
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
	const label = timeLabel(nextAt, locale, timeZone);
	const where = words.where(destination);
	if (prompt !== null) {
		return {
			reply: words.promptSet(
				notice.id,
				promptSummary(prompt),
				rule,
				label,
				where,
				notice.recipients.length === 0 ? null : mentions(notice),
				skipHolidays,
				timeZone,
			),
			reminder: summary({ ...notice, nextAt }, locale),
		};
	}
	const to = onlyRequester(notice, context.user) ? null : mentions(notice);
	return {
		reply:
			rule === null
				? words.setOnce(notice.id, label, where, to)
				: words.setRecurring(
						notice.id,
						rule,
						label,
						where,
						to,
						skipHolidays,
						timeZone,
					),
		reminder: summary({ ...notice, nextAt }, locale),
	};
}

/** Returns the first line of `prompt`, cut to {@link PROMPT_SUMMARY_LENGTH} characters, for the replies and the list. */
function promptSummary(prompt: string): string {
	const [first = ""] = prompt.trim().split("\n");
	const line = first.trim();
	return line.length > PROMPT_SUMMARY_LENGTH
		? `${line.slice(0, PROMPT_SUMMARY_LENGTH)}…`
		: line;
}

/**
 * Sets a morning agenda for {@link setReminder} with `agenda`.
 *
 * @throws {ToolError} When `at`, or someone other than the user, is given, the rule is unreadable, fires more than
 *   hourly or never, or the channel is asked for while the thread's channel is not bound (final).
 */
async function setAgenda(
	deps: {
		store: NoticeStore;
		scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
		cancelNotice: (scheduleId: string) => Promise<boolean>;
		channel: ChatChannel | null;
		now: () => number;
	},
	input: SetReminderInput,
	context: ReminderContext,
): Promise<SetReminderOutput> {
	const { locale, timeZone, user } = context;
	const words = noticeWords(locale);
	if (given(input.at) !== null) {
		throw new ToolError(words.agendaAt);
	}
	const recipients = readRecipients(user, input.recipient_user_ids, locale);
	if (
		recipients.some(
			(each) => each.platform !== user.platform || each.userId !== user.userId,
		)
	) {
		throw new ToolError(words.agendaOthers, { final: true });
	}
	const destination = readDestination(input.destination, locale);
	if (destination === "channel" && deps.channel === null) {
		throw new ToolError(words.unboundChannel, { final: true });
	}
	const rule = (given(input.cron) ?? DEFAULT_AGENDA_CRON).replace(/\s+/g, " ");
	const parsed = parseCron(rule);
	if (parsed === null) {
		throw new ToolError(words.unreadableRule(JSON.stringify(rule)));
	}
	if (firesMoreThanHourly(parsed)) {
		throw new ToolError(words.tooFrequent(JSON.stringify(rule)));
	}
	const nextAt = nextBusinessCronTime(parsed, deps.now(), timeZone);
	if (nextAt === null) {
		throw new ToolError(words.neverDue(JSON.stringify(rule)));
	}
	const earlier = deps.store
		.active()
		.filter(
			(notice) =>
				notice.content === "agenda" &&
				notice.createdBy.platform === user.platform &&
				notice.createdBy.userId === user.userId,
		);
	const notice = deps.store.create({
		createdBy: user,
		recipients: [user],
		text: words.agendaName,
		content: "agenda",
		destination,
		onceAt: null,
		rule,
		timeZone,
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
	const replaced: number[] = [];
	for (const old of earlier) {
		const cancelled = deps.store.cancel(old.id);
		if (cancelled === null) {
			continue;
		}
		replaced.push(old.id);
		if (cancelled.scheduleId !== null) {
			try {
				await deps.cancelNotice(cancelled.scheduleId);
			} catch (error) {
				// It is cancelled in `notices` already, and the handler drops a cancelled one when its schedule fires, so a
				// schedule left behind posts nothing.
				console.error(
					`could not cancel the schedule ${cancelled.scheduleId} of agenda ${old.id}`,
					error,
				);
			}
		}
	}
	const next = timeLabel(nextAt, locale, timeZone);
	return {
		reply: words.agendaSet(
			notice.id,
			rule,
			words.where(destination),
			next,
			replaced,
			timeZone,
		),
		reminder: summary({ ...notice, nextAt }, locale),
		replaced,
	};
}

/**
 * Lists the thread's reminders that are not cancelled and have a time left to send, the soonest first, each with whom
 * it mentions, when it is sent next and whether it is sent on holidays. The `list` operation of the `reminder` tool runs it; anyone in the thread may.
 *
 * @param deps `store` holds the thread's reminders.
 * @returns The lines to post, and the reminders as the model sees them.
 * @feature reminder
 */
export function listReminders(
	deps: { store: NoticeStore },
	context: ReminderContext,
): ListRemindersOutput {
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
					notice.recipients.length === 0 ? null : mentions(notice),
					notice.skipHolidays,
				),
			),
		].join("\n"),
		reminders,
	};
}

/** What {@link cancelReminder} needs. */
export interface CancelReminderDeps {
	/** Holds the thread's reminders. */
	store: NoticeStore;
	/** `ThreadSessionDeps.cancelNotice`. */
	cancelNotice: (scheduleId: string) => Promise<boolean>;
	/** Tells the agent's admins. */
	admins: AdminCheck;
}

/**
 * Cancels one of the thread's active reminders by its ID, so that it is not sent again; a schedule that fires anyway
 * sends nothing. Only who set it and the agent's admins may. The `cancel` operation of the `reminder` tool runs it.
 *
 * @param id The reminder's ID as the model gave it, checked here.
 * @returns The line to post, and the ID.
 * @throws {ToolError} When the ID is unreadable, or (final) is not one of the thread's active reminders, or the user
 *   neither set it nor is an admin.
 * @feature reminder
 */
export async function cancelReminder(
	deps: CancelReminderDeps,
	id: unknown,
	context: ReminderContext,
): Promise<CancelReminderOutput> {
	const words = noticeWords(context.locale);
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
 * repeats; none given means `fallback`, `requester` alone unless given.
 */
function readRecipients(
	requester: ChatUser,
	value: unknown,
	locale: Locale,
	fallback: ChatUser[] = [requester],
): ChatUser[] {
	const words = noticeWords(locale);
	if (value === undefined || value === null) {
		return fallback;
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
	return recipients.length === 0 ? fallback : recipients;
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
	return notice.nextAt === null
		? ""
		: timeLabel(notice.nextAt, locale, notice.timeZone);
}

/**
 * What a reminder is listed as: its text, for a morning agenda its name in `locale` (「朝の予定まとめ」), and for a
 * prompt the start of it (「プロンプト「…」」).
 */
export function shownText(notice: Notice, locale: Locale): string {
	switch (notice.content) {
		case "agenda":
			return noticeWords(locale).agendaName;
		case "prompt":
			return noticeWords(locale).promptName(promptSummary(notice.text));
		case "text":
			return notice.text;
	}
}

const SUMMARY_KINDS: Record<Notice["content"], ReminderSummary["kind"]> = {
	text: "reminder",
	agenda: "daily_agenda",
	prompt: "prompt",
};

function summary(notice: Notice, locale: Locale): ReminderSummary {
	return {
		id: notice.id,
		kind: SUMMARY_KINDS[notice.content],
		text: shownText(notice, locale),
		...(notice.content === "prompt" ? { prompt: notice.text } : {}),
		destination: notice.destination,
		cron: notice.rule,
		skip_holidays: notice.skipHolidays,
		next_at: nextAtLabel(notice, locale),
		created_by: notice.createdBy.userId,
		recipients: notice.recipients.map((user) => user.userId),
	};
}
