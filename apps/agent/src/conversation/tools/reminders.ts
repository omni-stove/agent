import type { NoticePayload } from "../../agents/thread-session";
import { MAX_HISTORY_CHANNELS } from "../../channel-history/types";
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

/** The rule of a weekly report draft when the user names no time or day: Fridays at 17:00. */
export const DEFAULT_WEEKLY_REPORT_CRON = "0 17 * * 5";

// A weekly report covers the week before each send, so two sends closer than this would report the same days twice.
// Under seven days, as a send moves by an hour when daylight saving time begins.
const MIN_WEEKLY_REPORT_GAP_MS = 6 * 24 * 60 * 60 * 1000;
// How many sends ahead a weekly report's rule is checked for being at least a week apart; a year of weekly ones.
const WEEKLY_REPORT_GAPS_CHECKED = 53;
// A channel as the model gives it: its ID, its mention, or its name with or without `#`.
const MAX_CHANNEL_LENGTH = 100;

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
	/** With `agenda`: `true` to offer the prep of the day's meetings that have a past record, shown to the user alone. */
	meeting_prep?: boolean;
	/** `true` to post a draft of the user's weekly report, written from their week, instead of a text. */
	weekly_report?: boolean;
	/** With `weekly_report`: the public channels whose posts by the user it is written from; the thread's own when left out. */
	channel_ids?: string[];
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
	 * `prompt` for one that runs a prompt (`set` with `prompt`); `weekly_report` for a weekly report draft (`set` with
	 * `weekly_report`).
	 */
	kind: "reminder" | "daily_agenda" | "prompt" | "weekly_report";
	/**
	 * What it reminds of; for a morning agenda or a weekly report draft, its name in the thread's language; for a
	 * prompt, its start.
	 */
	text: string;
	/** For a prompt: the whole prompt. */
	prompt?: string;
	/** For a weekly report draft: the channels whose posts it is written from. */
	channels?: string[];
	/** For a morning agenda: `true` when it offers the prep of the day's meetings. */
	meeting_prep?: boolean;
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
	/**
	 * For an agenda or a weekly report draft: the IDs of the user's earlier ones of the same kind in the thread that it
	 * replaced, now cancelled.
	 */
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
	/** `true` while an agenda's meeting prep can be shown to its owner alone (Slack); else `meeting_prep` is refused. */
	meetingPrep?: boolean;
	/**
	 * Given while the thread's weekly reports can be drafted when due, with `cancelNotice` that cancels the schedule of a
	 * weekly report draft it replaces; else `weekly_report` is refused.
	 */
	weeklyReport?: { cancelNotice: (scheduleId: string) => Promise<boolean> };
	/** The channel of the thread, whose posts a weekly report draft reads when no channel is named. */
	home?: ChatChannel;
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
 * Without `deps.agenda`, an agenda is refused. With `input.meeting_prep` too, the agenda also offers the prep of the
 * day's meetings that have a past record, as buttons in the thread that show it to the user alone; only with
 * `deps.meetingPrep` (Slack) and to the thread.
 *
 * With `deps.weeklyReport` and `input.weekly_report` `true` it sets a weekly report draft instead: a recurring notice
 * (`content` `weekly_report`) whose only recipient is the user, which posts to the thread a draft of their weekly report
 * written from the week up to each send, holidays included. Its rule is `cron`, or {@link DEFAULT_WEEKLY_REPORT_CRON}
 * when left out, and its sends must be at least about a week apart. The posts it reads are the user's in
 * `input.channel_ids` (at most `MAX_HISTORY_CHANNELS`, only on Slack), or in the thread's own channel when none is
 * named (on Slack; elsewhere none). A user who sets one again in the same thread replaces their earlier one, as an
 * agenda does. Without `deps.weeklyReport`, a weekly report draft is refused. No one has one unless they ask.
 *
 * @returns The reply that tells when it is sent (next) in the thread's language, and for an agenda or a weekly report
 *   draft which earlier ones it replaced; and the reminder as the model sees it.
 * @throws {ToolError} When the input is refused as above, is empty or unreadable, has both a text and a prompt, has a
 *   text longer than {@link MAX_TEXT_LENGTH} characters, gives `skip_holidays` without `cron`, names more than
 *   {@link MAX_RECIPIENTS} people, or gives channels to anything but a weekly report draft or the meeting prep to
 *   anything but an agenda.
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
	if (input.weekly_report === true) {
		if (deps.weeklyReport === undefined) {
			throw new ToolError(words.weeklyReportUnavailable, { final: true });
		}
		return setWeeklyReport(
			{ ...deps, cancelNotice: deps.weeklyReport.cancelNotice, now },
			input,
			context,
		);
	}
	if (Array.isArray(input.channel_ids) && input.channel_ids.length > 0) {
		throw new ToolError(words.channelsOnlyForWeeklyReport);
	}
	if (input.agenda === true) {
		if (deps.agenda === undefined) {
			throw new ToolError(words.agendaUnavailable, { final: true });
		}
		return setAgenda(
			{
				...deps,
				cancelNotice: deps.agenda.cancelNotice,
				meetingPrep: deps.meetingPrep === true,
				now,
			},
			input,
			context,
		);
	}
	if (input.meeting_prep === true) {
		throw new ToolError(words.prepOnlyForAgenda);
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
 *   hourly or never, or the channel is asked for while the thread's channel is not bound (final), or the meeting prep
 *   is asked for off Slack or with the channel (final).
 */
async function setAgenda(
	deps: {
		store: NoticeStore;
		scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
		cancelNotice: (scheduleId: string) => Promise<boolean>;
		channel: ChatChannel | null;
		meetingPrep: boolean;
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
	const meetingPrep = input.meeting_prep === true;
	if (meetingPrep && !deps.meetingPrep) {
		throw new ToolError(words.agendaPrepPlatform, { final: true });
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
	if (destination === "channel" && meetingPrep) {
		throw new ToolError(words.agendaPrepChannel, { final: true });
	}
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
		meetingPrep,
	});
	await scheduleOrRemove(deps, notice.id, nextAt);
	const replaced = await replaceEarlier(deps, earlier);
	const next = timeLabel(nextAt, locale, timeZone);
	return {
		reply: `${words.agendaSet(
			notice.id,
			rule,
			words.where(destination),
			next,
			replaced,
			timeZone,
		)}${meetingPrep ? words.agendaPrepSet : ""}`,
		reminder: summary({ ...notice, nextAt }, locale),
		replaced,
	};
}

/**
 * Sets a weekly report draft for {@link setReminder} with `weekly_report`.
 *
 * @throws {ToolError} When a text, a prompt, `at`, or someone other than the user is given, the channel is asked for
 *   (final), the rule is unreadable, fires more than hourly, more than about once a week or never, or the channels
 *   are unreadable, more than `MAX_HISTORY_CHANNELS`, or named off Slack.
 */
async function setWeeklyReport(
	deps: {
		store: NoticeStore;
		scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
		cancelNotice: (scheduleId: string) => Promise<boolean>;
		home?: ChatChannel;
		now: () => number;
	},
	input: SetReminderInput,
	context: ReminderContext,
): Promise<SetReminderOutput> {
	const { locale, timeZone, user } = context;
	const words = noticeWords(locale);
	if (given(input.text) !== null || given(input.prompt) !== null) {
		throw new ToolError(words.weeklyReportWithText);
	}
	if (given(input.at) !== null) {
		throw new ToolError(words.weeklyReportAt);
	}
	const recipients = readRecipients(user, input.recipient_user_ids, locale);
	if (
		recipients.some(
			(each) => each.platform !== user.platform || each.userId !== user.userId,
		)
	) {
		throw new ToolError(words.weeklyReportOthers, { final: true });
	}
	if (readDestination(input.destination, locale) === "channel") {
		throw new ToolError(words.weeklyReportChannel, { final: true });
	}
	const channels = readChannels(input.channel_ids, user, deps.home, locale);
	const cron = given(input.cron) ?? DEFAULT_WEEKLY_REPORT_CRON;
	const rule = cron.replace(/\s+/g, " ");
	const parsed = parseCron(rule);
	if (parsed === null) {
		throw new ToolError(words.unreadableRule(JSON.stringify(rule)));
	}
	if (firesMoreThanHourly(parsed)) {
		throw new ToolError(words.tooFrequent(JSON.stringify(rule)));
	}
	const nextAt = nextCronTime(parsed, deps.now(), timeZone);
	if (nextAt === null) {
		throw new ToolError(words.neverDue(JSON.stringify(rule)));
	}
	let at = nextAt;
	for (let gap = 0; gap < WEEKLY_REPORT_GAPS_CHECKED; gap++) {
		const following = nextCronTime(parsed, at, timeZone);
		if (following === null) {
			break;
		}
		if (following - at < MIN_WEEKLY_REPORT_GAP_MS) {
			throw new ToolError(words.weeklyReportTooOften(JSON.stringify(rule)));
		}
		at = following;
	}
	const earlier = deps.store
		.active()
		.filter(
			(notice) =>
				notice.content === "weekly_report" &&
				notice.createdBy.platform === user.platform &&
				notice.createdBy.userId === user.userId,
		);
	const notice = deps.store.create({
		createdBy: user,
		recipients: [user],
		text: words.weeklyReportName,
		content: "weekly_report",
		destination: "thread",
		onceAt: null,
		rule,
		timeZone,
		nextAt,
		channels,
	});
	await scheduleOrRemove(deps, notice.id, nextAt);
	const replaced = await replaceEarlier(deps, earlier);
	return {
		reply: words.weeklyReportSet(
			notice.id,
			rule,
			timeLabel(nextAt, locale, timeZone),
			channels.length === 0 ? null : channelsLabel(channels, locale),
			replaced,
			timeZone,
		),
		reminder: summary({ ...notice, nextAt }, locale),
		replaced,
	};
}

/** Schedules the first send of the notice `id` just recorded, removing it when that fails. */
async function scheduleOrRemove(
	deps: {
		store: NoticeStore;
		scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	},
	id: number,
	nextAt: number,
): Promise<void> {
	let scheduleId: string;
	try {
		scheduleId = await deps.scheduleNotice(new Date(nextAt), noticePayload(id));
	} catch (error) {
		deps.store.remove(id);
		throw error;
	}
	deps.store.scheduled(id, nextAt, scheduleId);
}

/**
 * Cancels `earlier`, the notices a new one replaces, and their schedules.
 *
 * @returns The IDs of those it cancelled.
 */
async function replaceEarlier(
	deps: {
		store: NoticeStore;
		cancelNotice: (scheduleId: string) => Promise<boolean>;
	},
	earlier: readonly Notice[],
): Promise<number[]> {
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
					`could not cancel the schedule ${cancelled.scheduleId} of reminder ${old.id}`,
					error,
				);
			}
		}
	}
	return replaced;
}

/**
 * Reads the channels the model gave for a weekly report draft, without repeats; none given means the thread's own
 * channel on Slack, and none elsewhere, where posts are not read.
 *
 * @throws {ToolError} When one is not a channel as `ChannelHistoryRequest.channels` takes them, there are more than
 *   `MAX_HISTORY_CHANNELS`, or they are given off Slack.
 */
function readChannels(
	value: unknown,
	user: ChatUser,
	home: ChatChannel | undefined,
	locale: Locale,
): string[] {
	const words = noticeWords(locale);
	if (value === undefined || value === null) {
		return user.platform === "slack" && home !== undefined
			? [home.channelId]
			: [];
	}
	if (!Array.isArray(value)) {
		throw new ToolError(words.channelInvalid(JSON.stringify(value)));
	}
	const channels: string[] = [];
	for (const raw of value) {
		const channel = typeof raw === "string" ? raw.trim() : "";
		if (
			channel === "" ||
			channel.length > MAX_CHANNEL_LENGTH ||
			/\s/.test(channel)
		) {
			throw new ToolError(words.channelInvalid(JSON.stringify(raw)));
		}
		if (!channels.includes(channel)) {
			channels.push(channel);
		}
	}
	if (channels.length === 0) {
		return readChannels(undefined, user, home, locale);
	}
	if (user.platform !== "slack") {
		throw new ToolError(words.weeklyReportChannelsOff, { final: true });
	}
	if (channels.length > MAX_HISTORY_CHANNELS) {
		throw new ToolError(words.tooManyChannels(MAX_HISTORY_CHANNELS));
	}
	return channels;
}

/** Writes `channels` as the replies show them: an ID as a channel mention, a name with `#`. */
function channelsLabel(channels: readonly string[], locale: Locale): string {
	return channels
		.map((channel) => {
			if (channel.startsWith("<#") || channel.startsWith("#")) {
				return channel;
			}
			return /^[CG][A-Z0-9]{2,}$/.test(channel)
				? `<#${channel}>`
				: `#${channel}`;
		})
		.join(locale === "ja" ? "、" : ", ");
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
		case "weekly_report":
			return noticeWords(locale).weeklyReportName;
		case "text":
			return notice.text;
	}
}

const SUMMARY_KINDS: Record<Notice["content"], ReminderSummary["kind"]> = {
	text: "reminder",
	agenda: "daily_agenda",
	prompt: "prompt",
	weekly_report: "weekly_report",
};

function summary(notice: Notice, locale: Locale): ReminderSummary {
	return {
		id: notice.id,
		kind: SUMMARY_KINDS[notice.content],
		text: shownText(notice, locale),
		...(notice.content === "prompt" ? { prompt: notice.text } : {}),
		...(notice.content === "weekly_report"
			? { channels: notice.channels }
			: {}),
		...(notice.content === "agenda" && notice.meetingPrep
			? { meeting_prep: true }
			: {}),
		destination: notice.destination,
		cron: notice.rule,
		skip_holidays: notice.skipHolidays,
		next_at: nextAtLabel(notice, locale),
		created_by: notice.createdBy.userId,
		recipients: notice.recipients.map((user) => user.userId),
	};
}
