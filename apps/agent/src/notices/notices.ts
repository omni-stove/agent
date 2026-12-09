import type { NoticeHandler, NoticePayload } from "../agents/thread-session";
import type { ChatChannel } from "../channels/resolver";
import type { LocaleSource } from "../i18n/locale";
import { mention } from "../questions/card";
import { nextCronTime, parseCron } from "./cron";
import { noticeWords } from "./messages";
import type { NoticeStore } from "./store";

/** The `kind` of the payloads the reminders are scheduled with; register {@link handleNotice} under it. */
export const NOTICE_KIND = "notice";

/** Returns the payload that schedules a send of the reminder `id`. */
export function noticePayload(id: number): NoticePayload {
	return { kind: NOTICE_KIND, id };
}

/**
 * Builds the handler of the reminders users asked for (`set_reminder`), for
 * `ThreadSession.handleNotices(NOTICE_KIND, handleNotice(deps))`.
 *
 * When a reminder's schedule wakes up, the handler reads it from `notices` and posts the mention of who asked
 * and what they asked to be reminded of, to the thread or to the top level of the thread's bound channel. A
 * reminder that was cancelled, has nothing left to send, or is not due yet (a schedule left over from a send that
 * already moved it on) is dropped without posting. A one-time reminder is then finished; a recurring one is
 * scheduled again at the next time its rule gives after the one just sent, holidays included.
 *
 * @param deps `store` holds the thread's reminders; `scheduleNotice` is `ThreadSessionDeps.scheduleNotice`;
 *   `channel` returns the thread's channel while it is bound to a repo, else `null`, in which case a reminder
 *   for the channel is posted to the thread instead; `locale` is the thread's language; `now` (Unix epoch
 *   milliseconds) defaults to `Date.now`.
 * @returns A handler that throws when posting fails, so that the schedule retries the send, and when the next
 *   send of a recurring reminder cannot be scheduled, whose retry then posts it once more rather than end it.
 */
export function handleNotice(deps: {
	store: NoticeStore;
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	channel: () => Promise<ChatChannel | null>;
	locale: LocaleSource;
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
		const markdown = noticeWords(deps.locale()).notice(
			mention(notice.createdBy),
			notice.text,
		);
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
		const next = nextCronTime(rule, Math.max(now(), notice.nextAt));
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
