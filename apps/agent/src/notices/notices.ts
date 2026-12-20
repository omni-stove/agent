import type {
	NoticeHandler,
	NoticePayload,
	NoticePoster,
} from "../agents/thread-session";
import { isJapaneseDayOff } from "../calendar/holidays";
import type { ChatChannel } from "../channels/resolver";
import type { LocaleSource } from "../i18n/locale";
import type { TimeZone } from "../i18n/time-zone";
import { mention } from "../questions/card";
import { absenceWindow, judgeSharedAbsence } from "../reminders/absence";
import type { ReminderAbsence } from "../reminders/reminders";
import { timeLabel } from "../reminders/schedule";
import type { ChatUser, UnattendedRun } from "../types";
import {
	type AgendaCalendar,
	type AgendaTasks,
	agendaMarkdown,
} from "./agenda";
import { type CronRule, nextCronTime, parseCron } from "./cron";
import { noticeWords } from "./messages";
import { failedAttempts, sendRetryDelay } from "./retry";
import type { Notice, NoticeStore } from "./store";

/** The `kind` of the payloads the reminders are scheduled with; register {@link handleNotice} under it. */
export const NOTICE_KIND = "notice";

/**
 * Returns the payload that schedules a send of the reminder `id`.
 *
 * @param attempt How many times in a row posting this send has failed; left out for a send not yet tried.
 */
export function noticePayload(id: number, attempt = 0): NoticePayload {
	return attempt > 0
		? { kind: NOTICE_KIND, id, attempt }
		: { kind: NOTICE_KIND, id };
}

/**
 * Schedules again the reminders of the thread that have a time left to send but no schedule to send it: one whose
 * schedule was dropped after the Agent's own retries failed, or whose next schedule could not be made. Each is
 * scheduled at its `nextAt`, or now when that has passed. The thread Agent calls it on start.
 *
 * @param deps `store` holds the thread's reminders; `scheduleNotice` is `ThreadSessionDeps.scheduleNotice`;
 *   `hasSchedule` tells whether the Agent still holds the schedule of an ID; `now` (Unix epoch milliseconds)
 *   defaults to `Date.now`.
 * @returns The IDs of the reminders scheduled again.
 */
export async function rescheduleLapsedNotices(deps: {
	store: NoticeStore;
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	hasSchedule: (scheduleId: string) => Promise<boolean>;
	now?: () => number;
}): Promise<number[]> {
	const now = deps.now ?? Date.now;
	const rescheduled: number[] = [];
	for (const notice of deps.store.active()) {
		if (notice.nextAt === null) {
			continue;
		}
		if (
			notice.scheduleId !== null &&
			(await deps.hasSchedule(notice.scheduleId))
		) {
			continue;
		}
		const at = Math.max(notice.nextAt, now());
		const scheduleId = await deps.scheduleNotice(
			new Date(at),
			noticePayload(notice.id),
		);
		deps.store.scheduled(notice.id, at, scheduleId);
		rescheduled.push(notice.id);
	}
	return rescheduled;
}

/**
 * Builds the handler of the reminders users asked for (`reminder`'s `set`), for
 * `ThreadSession.handleNotices(NOTICE_KIND, handleNotice(deps))`.
 *
 * When a reminder's schedule wakes up, the handler reads it from `notices` and posts the mentions of its recipients
 * and what they are to be reminded of, to the thread or to the top level of the thread's bound channel. A
 * reminder that was cancelled, has nothing left to send, or is not due yet (a schedule left over from a send that
 * already moved it on) is dropped without posting. A one-time reminder is then finished; a recurring one is
 * scheduled again at the next time its rule gives after the one just sent, holidays included.
 *
 * With `calendar`, the recipients' calendars are read first (see `judgeSharedAbsence`): when every recipient with a
 * Google link is away on the day it is due, nothing is posted and the reminder is scheduled again for 9:00, in the time zone it was
 * set in, of the first business day one of them is back. Recipients without a link are left out of the judgement, so a
 * reminder none of whose recipients has one is sent as usual, as is one whose calendars cannot all be read.
 *
 * A morning agenda (`content` `agenda`, set with `reminder`'s `set` and `agenda`) posts, instead of a text, the agenda of the
 * day it is sent on (in the time zone it was set in) read from the calendar of who set it (`agendaMarkdown`), mentioning them; it is never
 * postponed for absence. On a Japanese day off (`isJapaneseDayOff`) it posts nothing, and each send is scheduled at
 * the next time its rule gives that is not a day off.
 *
 * A recurring reminder set with `skip_holidays` (`skipHolidays`) likewise posts nothing when it comes on a Japanese
 * day off, and each of its sends is scheduled at the next time its rule gives that is not one; the others are sent on
 * holidays.
 *
 * A prompt (`content` `prompt`, set with `reminder`'s `set` and `prompt`) is run, when due, by `prompt.run` as who set
 * it, given what its latest run had to tell (`lastResult`); it is never postponed for absence. When the run returns
 * `null` nothing is posted and `lastResult` is kept; a text is kept as `lastResult` and posted where the prompt goes,
 * mentioning only the people named when it was set. A run that throws is told to the thread in a short line and the
 * next time scheduled; one that throws {@link PromptRequesterNotAllowedError} cancels the prompt, told to the
 * thread. A result whose post failed is kept in `unpostedResults` and posted again by the retry without running the
 * prompt again. Without `prompt`, a due prompt is skipped (logged).
 *
 * When posting fails, the send is scheduled again after `sendRetryDelay` (5 minutes, doubling up to an hour), with
 * the failures so far in the payload's `attempt`, and `nextAt` moves to it. A recurring reminder whose retry would
 * fall on or after its next time, or that failed `MAX_SEND_RETRIES` times, gives up the time (and a prompt the
 * results it was posting) and is scheduled at its next one; a one-time reminder that failed that many times is
 * finished.
 *
 * @param deps `store` holds the thread's reminders; `scheduleNotice` is `ThreadSessionDeps.scheduleNotice`;
 *   `channel` returns the thread's channel while it is bound to a repo, else `null`, in which case a reminder
 *   for the channel is posted to the thread instead; `locale` is the thread's language; `calendar` reads a user's
 *   busy intervals (`null` for one without a Google link), and without it reminders are never postponed; `agenda`
 *   reads a user's events for the morning agendas (`googleCalendarAgendaFor`), without which they say the calendar
 *   could not be read; `tasks` reads their due to-dos, without which the agendas list none; `prompt` runs the
 *   prompts, with the thread's channel and thread IDs the run is told; `now` (Unix epoch milliseconds) defaults to
 *   `Date.now`.
 * @returns A handler that throws when a retry, a postponement or the next send cannot be scheduled, so that the
 *   schedule retries it; a reminder whose schedule is lost that way is scheduled again by
 *   {@link rescheduleLapsedNotices}.
 * @feature reminder
 */
export function handleNotice(deps: {
	store: NoticeStore;
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	channel: () => Promise<ChatChannel | null>;
	locale: LocaleSource;
	calendar?: ReminderAbsence["calendar"];
	agenda?: AgendaCalendar;
	tasks?: AgendaTasks;
	prompt?: PromptRunner;
	now?: () => number;
}): NoticeHandler {
	const now = deps.now ?? Date.now;
	const noticeDeps: NoticeDeps = { ...deps, now };
	return async (payload, post) => {
		const id = payload.id;
		if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
			console.warn(
				`notice dropped: no reminder ID in ${JSON.stringify(payload)}`,
			);
			return;
		}
		const notice = deps.store.get(id);
		if (notice === null) {
			console.warn(`notice dropped: reminder ${id} does not exist`);
			return;
		}
		if (
			notice.cancelledAt !== null ||
			notice.nextAt === null ||
			notice.nextAt > now()
		) {
			return;
		}
		// Judged on today rather than on `nextAt`, as the morning agenda is. A retry, and a prompt's results waiting
		// to be posted, only post again what was due on the day it first came, so they are not held back.
		if (
			notice.skipHolidays &&
			failedAttempts(payload) === 0 &&
			notice.unpostedResults.length === 0 &&
			isJapaneseDayOff(new Date(now()), notice.timeZone)
		) {
			await scheduleFollowing(deps, id, followingSendTime(notice, now()));
			return;
		}
		if (notice.content === "prompt") {
			await runPromptNotice(noticeDeps, notice, payload, post);
			return;
		}
		const agenda = notice.content === "agenda";
		const to = notice.recipients.map(mention).join(" ");
		let markdown: string | null;
		if (agenda) {
			// Judged on today rather than on `nextAt`, as the agenda is of the day it is posted on.
			const at = now();
			markdown = isJapaneseDayOff(new Date(at), notice.timeZone)
				? null
				: await agendaMarkdown({
						user: notice.createdBy,
						to,
						now: at,
						timeZone: notice.timeZone,
						locale: deps.locale(),
						calendar: deps.agenda,
						tasks: deps.tasks,
					});
		} else {
			if (deps.calendar !== undefined) {
				// Judged on today rather than on `nextAt`: for a send that arrives late, the days already gone do not matter.
				const at = now();
				const postponeTo = await sharedAbsence(
					deps.calendar,
					notice.recipients,
					at,
					notice.timeZone,
				);
				if (postponeTo !== null) {
					const scheduleId = await deps.scheduleNotice(
						new Date(postponeTo),
						noticePayload(id),
					);
					deps.store.scheduled(id, postponeTo, scheduleId);
					return;
				}
			}
			markdown = noticeWords(deps.locale()).notice(to, notice.text);
		}
		if (markdown !== null) {
			try {
				await postToDestination(deps, notice, markdown, post);
			} catch (error) {
				await retryOrGiveUp(noticeDeps, notice, payload, error);
				return;
			}
			const after = deps.store.get(id);
			if (after === null || after.cancelledAt !== null) {
				return;
			}
		}
		await scheduleFollowing(deps, id, followingSendTime(notice, now()));
	};
}

/**
 * Thrown by the {@link UnattendedRun} given to {@link handleNotice} as `prompt.run` when whoever set the prompt can no
 * longer use the agent (they left the workspace, lost access to the channel, ...). The prompt reminder is then
 * cancelled and the thread told, rather than its run counted as a failure and tried again next time.
 */
export class PromptRequesterNotAllowedError extends Error {
	constructor(message = "the requester can no longer use the agent") {
		super(message);
		this.name = "PromptRequesterNotAllowedError";
	}
}

/** What {@link handleNotice} reads and writes for one notice. */
interface NoticeDeps {
	store: NoticeStore;
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	channel: () => Promise<ChatChannel | null>;
	locale: LocaleSource;
	prompt?: PromptRunner;
	now: () => number;
}

/** What runs the `prompt` reminders: the run itself and where the thread is, which the run is told. */
export interface PromptRunner {
	run: UnattendedRun;
	/** The platform's ID of the thread's channel. */
	channelId: string;
	/** The Chat SDK thread ID of the thread. */
	threadId: string;
}

/**
 * Sends a due `prompt` reminder for {@link handleNotice}: posts again the results whose post failed, if it has any,
 * without running the prompt; otherwise runs it as who set it with the previous result, and posts what it returns
 * (nothing for `null`). A failed run is told to the thread and the next time is scheduled; a requester who can no
 * longer use the agent cancels it, told to the thread.
 */
async function runPromptNotice(
	deps: NoticeDeps,
	notice: Notice,
	payload: NoticePayload,
	post: NoticePoster,
): Promise<void> {
	const { id } = notice;
	const words = noticeWords(deps.locale());
	let current = notice;
	if (current.unpostedResults.length === 0) {
		if (deps.prompt === undefined) {
			console.error(
				`prompt ${id} cannot run: no runner is given; skipping this time`,
			);
			await scheduleFollowing(deps, id, followingSendTime(notice, deps.now()));
			return;
		}
		let result: string | null;
		try {
			result = await deps.prompt.run({
				requestedBy: notice.createdBy,
				channelId: deps.prompt.channelId,
				threadId: deps.prompt.threadId,
				prompt: notice.text,
				previousResult: notice.lastResult,
				trigger: "schedule",
			});
		} catch (error) {
			if (error instanceof PromptRequesterNotAllowedError) {
				console.warn(`prompt ${id} stopped: ${error.message}`);
				deps.store.cancel(id);
				await tellThread(
					post,
					words.promptStopped(id, mention(notice.createdBy)),
					id,
				);
				return;
			}
			console.error(`prompt ${id} failed to run`, error);
			const next = followingSendTime(notice, deps.now());
			await tellThread(
				post,
				words.promptFailed(
					id,
					next === null
						? null
						: timeLabel(next, deps.locale(), notice.timeZone),
				),
				id,
			);
			await scheduleFollowing(deps, id, next);
			return;
		}
		const text = result?.trim() ?? "";
		deps.store.ran(id, text === "" ? null : text, deps.now());
		const after = deps.store.get(id);
		// Cancelled while it ran: what it found is not posted.
		if (after === null || after.cancelledAt !== null) {
			return;
		}
		current = after;
	}
	const to = current.recipients.map(mention).join(" ");
	for (const result of current.unpostedResults) {
		try {
			await postToDestination(
				deps,
				current,
				to === "" ? result : `${to} ${result}`,
				post,
			);
		} catch (error) {
			await retryOrGiveUp(deps, current, payload, error);
			return;
		}
		deps.store.posted(id);
	}
	const after = deps.store.get(id);
	if (after === null || after.cancelledAt !== null) {
		return;
	}
	await scheduleFollowing(deps, id, followingSendTime(notice, deps.now()));
}

/** Posts a note about the `prompt` reminder `id` to the thread, logging rather than throwing when that fails. */
async function tellThread(
	post: NoticePoster,
	markdown: string,
	id: number,
): Promise<void> {
	try {
		await post.thread(markdown);
	} catch (error) {
		console.error(`could not tell the thread about prompt ${id}`, error);
	}
}

/**
 * Posts `markdown` where `notice` goes: the bound channel's top level for `channel` (the thread when the channel is
 * no longer bound), else the thread.
 */
async function postToDestination(
	deps: Pick<NoticeDeps, "channel">,
	notice: Notice,
	markdown: string,
	post: NoticePoster,
): Promise<void> {
	const channel =
		notice.destination === "channel" ? await deps.channel() : null;
	if (channel !== null) {
		await post.channel(channel, markdown);
		return;
	}
	if (notice.destination === "channel") {
		console.warn(
			`reminder ${notice.id} posted to the thread: its channel is no longer bound`,
		);
	}
	await post.thread(markdown);
}

/**
 * After a post of `notice` failed, schedules it again after `sendRetryDelay`, or, when that would fall on or after its
 * next time or the retries ran out, gives this time up (dropping a `prompt`'s results waiting to be posted) and
 * schedules the next time.
 */
async function retryOrGiveUp(
	deps: Pick<NoticeDeps, "store" | "scheduleNotice" | "now">,
	notice: Notice,
	payload: NoticePayload,
	error: unknown,
): Promise<void> {
	const { id } = notice;
	const failures = failedAttempts(payload) + 1;
	const delay = sendRetryDelay(failures);
	const retryAt = delay === null ? null : deps.now() + delay;
	const next = followingSendTime(notice, deps.now());
	if (retryAt !== null && (next === null || retryAt < next)) {
		console.warn(
			`reminder ${id} could not be posted (${failures} in a row); retrying at ${new Date(retryAt).toISOString()}`,
			error,
		);
		const scheduleId = await deps.scheduleNotice(
			new Date(retryAt),
			noticePayload(id, failures),
		);
		deps.store.scheduled(id, retryAt, scheduleId);
		return;
	}
	console.error(
		`reminder ${id} could not be posted (${failures} in a row); giving up this time`,
		error,
	);
	if (notice.content === "prompt") {
		deps.store.dropUnposted(id);
	}
	await scheduleFollowing(deps, id, next);
}

/**
 * Returns when the reminder `notice`, due now, is sent after this time: `null` for a one-time one, for one whose
 * rule cannot be read (logged) or never fires again.
 */
function followingSendTime(notice: Notice, now: number): number | null {
	const rule = notice.rule === null ? null : parseCron(notice.rule);
	if (rule === null) {
		if (notice.rule !== null) {
			console.error(
				`reminder ${notice.id} stops: its rule ${JSON.stringify(notice.rule)} cannot be read`,
			);
		}
		return null;
	}
	// Counted from the later of the two so that a send delayed past several times does not post them all.
	const from = Math.max(now, notice.nextAt ?? now);
	return notice.content === "agenda" || notice.skipHolidays
		? nextBusinessCronTime(rule, from, notice.timeZone)
		: nextCronTime(rule, from, notice.timeZone);
}

/** Schedules the reminder `id` at `next`, or finishes it when `next` is `null`. */
async function scheduleFollowing(
	deps: {
		store: NoticeStore;
		scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	},
	id: number,
	next: number | null,
): Promise<void> {
	if (next === null) {
		deps.store.finished(id);
		return;
	}
	const scheduleId = await deps.scheduleNotice(
		new Date(next),
		noticePayload(id),
	);
	deps.store.scheduled(id, next, scheduleId);
}

// Bounds the search for a time that is not a day off; the longest run of days off is the year-end break.
const MAX_SKIPPED_DAYS_OFF = 31;

/**
 * Returns the first time after `after` that `rule` fires on a day of `zone` that is not a Japanese day off
 * (`isJapaneseDayOff`), for the morning agendas and the reminders set to skip holidays, which are not posted on those
 * days.
 *
 * @param after Unix epoch milliseconds; the result is strictly later.
 * @returns Unix epoch milliseconds, or `null` if the rule never fires. When the rule fires on nothing but days off
 *   for longer than the search goes, the last time looked at, on which the handler posts nothing and looks again.
 */
export function nextBusinessCronTime(
	rule: CronRule,
	after: number,
	zone: TimeZone,
): number | null {
	let at = nextCronTime(rule, after, zone);
	for (
		let skipped = 0;
		at !== null &&
		isJapaneseDayOff(new Date(at), zone) &&
		skipped < MAX_SKIPPED_DAYS_OFF;
		skipped++
	) {
		at = nextCronTime(rule, at, zone);
	}
	return at;
}

/**
 * Reads the calendars of `recipients` and returns when a reminder due `now` should be sent instead because all of
 * them with a Google link are away, or `null` to send it now.
 */
async function sharedAbsence(
	calendar: ReminderAbsence["calendar"],
	recipients: readonly ChatUser[],
	now: number,
	zone: TimeZone,
): Promise<number | null> {
	const range = absenceWindow(now, now, zone);
	const read = await Promise.all(
		recipients.map(async (user) => {
			try {
				return { busy: await calendar.busyIntervals(user, range) };
			} catch (error) {
				console.warn(
					`could not read the calendar of ${user.platform}:${user.userId}; reminding as usual`,
					error,
				);
				return null;
			}
		}),
	);
	// One recipient whose calendar could not be read may be present, so the reminder is not held back for them.
	if (read.some((entry) => entry === null)) {
		return null;
	}
	const busy = read.flatMap((entry) =>
		entry === null || entry.busy === null ? [] : [entry.busy],
	);
	return judgeSharedAbsence({ busy, dueAt: now, now, zone });
}
