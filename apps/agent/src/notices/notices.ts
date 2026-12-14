import type { NoticeHandler, NoticePayload } from "../agents/thread-session";
import { isJapaneseDayOff } from "../calendar/holidays";
import type { ChatChannel } from "../channels/resolver";
import type { LocaleSource } from "../i18n/locale";
import { mention } from "../questions/card";
import { absenceWindow, judgeSharedAbsence } from "../reminders/absence";
import type { ReminderAbsence } from "../reminders/reminders";
import type { ChatUser } from "../types";
import {
	type AgendaCalendar,
	type AgendaTasks,
	agendaMarkdown,
} from "./agenda";
import { type CronRule, nextCronTime, parseCron } from "./cron";
import { noticeWords } from "./messages";
import type { NoticeStore } from "./store";

/** The `kind` of the payloads the reminders are scheduled with; register {@link handleNotice} under it. */
export const NOTICE_KIND = "notice";

/** Returns the payload that schedules a send of the reminder `id`. */
export function noticePayload(id: number): NoticePayload {
	return { kind: NOTICE_KIND, id };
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
 * Google link is away on the day it is due, nothing is posted and the reminder is scheduled again for 9:00 JST of
 * the first business day one of them is back. Recipients without a link are left out of the judgement, so a
 * reminder none of whose recipients has one is sent as usual, as is one whose calendars cannot all be read.
 *
 * A morning agenda (`content` `agenda`, set with `reminder`'s `set` and `agenda`) posts, instead of a text, the agenda of the
 * day it is sent on (JST) read from the calendar of who set it (`agendaMarkdown`), mentioning them; it is never
 * postponed for absence. On a Japanese day off (`isJapaneseDayOff`) it posts nothing, and each send is scheduled at
 * the next time its rule gives that is not a day off.
 *
 * @param deps `store` holds the thread's reminders; `scheduleNotice` is `ThreadSessionDeps.scheduleNotice`;
 *   `channel` returns the thread's channel while it is bound to a repo, else `null`, in which case a reminder
 *   for the channel is posted to the thread instead; `locale` is the thread's language; `calendar` reads a user's
 *   busy intervals (`null` for one without a Google link), and without it reminders are never postponed; `agenda`
 *   reads a user's events for the morning agendas (`googleCalendarAgendaFor`), without which they say the calendar
 *   could not be read; `tasks` reads their due to-dos, without which the agendas list none; `now` (Unix epoch
 *   milliseconds) defaults to `Date.now`.
 * @returns A handler that throws when posting fails or a postponement cannot be scheduled, so that the schedule
 *   retries the send, and when the next send of a recurring reminder cannot be scheduled, whose retry then posts it
 *   once more rather than end it.
 */
export function handleNotice(deps: {
	store: NoticeStore;
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	channel: () => Promise<ChatChannel | null>;
	locale: LocaleSource;
	calendar?: ReminderAbsence["calendar"];
	agenda?: AgendaCalendar;
	tasks?: AgendaTasks;
	now?: () => number;
}): NoticeHandler {
	const now = deps.now ?? Date.now;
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
		const agenda = notice.content === "agenda";
		const to = notice.recipients.map(mention).join(" ");
		let markdown: string | null;
		if (agenda) {
			// Judged on today rather than on `nextAt`, as the agenda is of the day it is posted on.
			const at = now();
			markdown = isJapaneseDayOff(new Date(at))
				? null
				: await agendaMarkdown({
						user: notice.createdBy,
						to,
						now: at,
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
			const channel =
				notice.destination === "channel" ? await deps.channel() : null;
			if (channel !== null) {
				await post.channel(channel, markdown);
			} else {
				if (notice.destination === "channel") {
					console.warn(
						`reminder ${id} posted to the thread: its channel is no longer bound`,
					);
				}
				await post.thread(markdown);
			}
			const after = deps.store.get(id);
			if (after === null || after.cancelledAt !== null) {
				return;
			}
		}
		const rule = notice.rule === null ? null : parseCron(notice.rule);
		if (rule === null) {
			if (notice.rule !== null) {
				console.error(
					`reminder ${id} stops: its rule ${JSON.stringify(notice.rule)} cannot be read`,
				);
			}
			deps.store.finished(id);
			return;
		}
		// Counted from the later of the two so that a send delayed past several times does not post them all.
		const from = Math.max(now(), notice.nextAt);
		const next = agenda
			? nextBusinessCronTime(rule, from)
			: nextCronTime(rule, from);
		if (next === null) {
			deps.store.finished(id);
			return;
		}
		const scheduleId = await deps.scheduleNotice(
			new Date(next),
			noticePayload(id),
		);
		deps.store.scheduled(id, next, scheduleId);
	};
}

// Bounds the search for a time that is not a day off; the longest run of days off is the year-end break.
const MAX_SKIPPED_DAYS_OFF = 31;

/**
 * Returns the first time after `after` that `rule` fires on a JST day that is not a Japanese day off
 * (`isJapaneseDayOff`), for the morning agendas, which are not posted on those days.
 *
 * @param after Unix epoch milliseconds; the result is strictly later.
 * @returns Unix epoch milliseconds, or `null` if the rule never fires. When the rule fires on nothing but days off
 *   for longer than the search goes, the last time looked at, on which the handler posts nothing and looks again.
 */
export function nextBusinessCronTime(
	rule: CronRule,
	after: number,
): number | null {
	let at = nextCronTime(rule, after);
	for (
		let skipped = 0;
		at !== null &&
		isJapaneseDayOff(new Date(at)) &&
		skipped < MAX_SKIPPED_DAYS_OFF;
		skipped++
	) {
		at = nextCronTime(rule, at);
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
): Promise<number | null> {
	const range = absenceWindow(now, now);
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
	return judgeSharedAbsence({ busy, dueAt: now, now });
}
