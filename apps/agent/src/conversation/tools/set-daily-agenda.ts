import type { NoticePayload } from "../../agents/thread-session";
import type { ChatChannel } from "../../channels/resolver";
import type { Locale } from "../../i18n/locale";
import { parseCron } from "../../notices/cron";
import { noticeWords } from "../../notices/messages";
import { nextBusinessCronTime, noticePayload } from "../../notices/notices";
import type { NoticeDestination, NoticeStore } from "../../notices/store";
import { jstLabel } from "../../reminders/schedule";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { type ReminderSummary, readDestination } from "./reminders";

/** The time the agenda is posted at when the user names none. */
export const DEFAULT_AGENDA_TIME = "08:30";

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** The input of `set_daily_agenda`, as the model sends it. */
export interface SetDailyAgendaInput {
	/** `HH:mm` in JST; {@link DEFAULT_AGENDA_TIME} when left out. */
	time?: string;
	/** `thread` (the default), or `channel` only when the user asked to post to the channel. */
	destination?: NoticeDestination;
}

/** What `set_daily_agenda` returns to the model. */
export interface SetDailyAgendaOutput {
	/** The line to post to the thread, which tells when the agenda is posted (next). */
	reply: string;
	reminder: ReminderSummary;
	/** The IDs of the user's earlier agendas in the thread that this one replaced, now cancelled. */
	replaced: number[];
}

/**
 * Builds the conversation tool `set_daily_agenda`, with which a user has the agent post, every business morning, that
 * day's events of their own Google Calendar (and their due to-dos) to the thread, or to the top level of the thread's
 * channel while it is bound to a repo.
 *
 * It records a recurring notice (`content` `agenda`) on `M H * * 1-5` in JST whose only recipient is the user, and
 * schedules its first send on a day that is not a Japanese day off with a `NOTICE_KIND` payload, which `handleNotice`
 * handles. A user who asks again in the same thread replaces their earlier agenda: the new one is made first, then
 * the earlier ones are cancelled, so that a failure leaves the earlier one in place. It is listed and cancelled with
 * the other reminders (`list_reminders`, `cancel_reminder`). Anyone in the thread may call it. Register it in the
 * turn's `ToolRegistry`.
 *
 * @param deps `store` holds the thread's reminders; `scheduleNotice` and `cancelNotice` are
 *   `ThreadSessionDeps.scheduleNotice` and `ThreadSessionDeps.cancelNotice`; `channel` is the thread's channel while
 *   it is bound to a repo, else `null`; `now` (Unix epoch milliseconds) defaults to `Date.now`.
 * @returns A tool whose reply tells when the agenda is posted next and which earlier ones it replaced, in the
 *   thread's language.
 * @throws {ToolError} From `run`, when the time is not `HH:mm`, the destination is unknown, or the channel is asked
 *   for while the thread's channel is not bound (final).
 */
export function setDailyAgendaTool(deps: {
	store: NoticeStore;
	scheduleNotice: (at: Date, payload: NoticePayload) => Promise<string>;
	cancelNotice: (scheduleId: string) => Promise<boolean>;
	channel: ChatChannel | null;
	now?: () => number;
}): ConversationTool<SetDailyAgendaInput, SetDailyAgendaOutput> {
	const now = deps.now ?? Date.now;
	return {
		name: "set_daily_agenda",
		description: [
			"Post the user's own Google Calendar events of the day (and their due to-dos) every business-day morning, mentioning them.",
			`Give \`time\` (HH:mm, JST) only when the user names one; it defaults to ${DEFAULT_AGENDA_TIME}.`,
			"Set `destination` to `channel` only when the user asks for the channel. Asking again replaces the user's earlier one in this thread;",
			"it is listed and cancelled with the other reminders. Tell the user the reply.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				time: {
					type: "string",
					description: `HH:mm in JST, e.g. 08:30. Omit for ${DEFAULT_AGENDA_TIME}.`,
				},
				destination: {
					type: "string",
					enum: ["thread", "channel"],
					description:
						"Where to post: `thread` (default), or `channel` only if the user asked for the channel.",
				},
			},
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale, user } = context;
			const words = noticeWords(locale);
			const time = readTime(input.time, locale);
			const destination = readDestination(input.destination, locale);
			if (destination === "channel" && deps.channel === null) {
				throw new ToolError(words.unboundChannel, { final: true });
			}
			const rule = `${time.minute} ${time.hour} * * 1-5`;
			const parsed = parseCron(rule);
			const nextAt =
				parsed === null ? null : nextBusinessCronTime(parsed, now());
			if (nextAt === null) {
				throw new Error(`the agenda rule ${rule} never fires`);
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
						// It is cancelled in `notices` already, and the handler drops a cancelled one when its schedule
						// fires, so a schedule left behind posts nothing.
						console.error(
							`could not cancel the schedule ${cancelled.scheduleId} of agenda ${old.id}`,
							error,
						);
					}
				}
			}
			const next = jstLabel(nextAt, locale);
			return {
				reply: words.agendaSet(
					notice.id,
					time.label,
					words.where(destination),
					next,
					replaced,
				),
				reminder: {
					id: notice.id,
					kind: "daily_agenda",
					text: words.agendaName,
					destination,
					cron: rule,
					next_at: next,
					created_by: user.userId,
					recipients: [user.userId],
				},
				replaced,
			};
		},
	};
}

/** Reads the `HH:mm` the model gave; left out or blank is {@link DEFAULT_AGENDA_TIME}. */
function readTime(
	value: unknown,
	locale: Locale,
): { hour: number; minute: number; label: string } {
	const text =
		value === undefined ||
		value === null ||
		(typeof value === "string" && value.trim() === "")
			? DEFAULT_AGENDA_TIME
			: value;
	const match = typeof text === "string" ? TIME.exec(text.trim()) : null;
	if (match === null) {
		throw new ToolError(
			noticeWords(locale).unreadableTime(JSON.stringify(value)),
		);
	}
	const hour = Number(match[1]);
	const minute = Number(match[2]);
	return {
		hour,
		minute,
		label: `${String(hour).padStart(2, "0")}:${match[2]}`,
	};
}
