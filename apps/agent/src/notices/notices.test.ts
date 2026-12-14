import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoticePayload, NoticePoster } from "../agents/thread-session";
import type { ChatChannel } from "../channels/resolver";
import type { BusyInterval } from "../google/calendar";
import {
	type AgendaEvent,
	GoogleCalendarAgendaError,
} from "../google/calendar-agenda";
import type { TaskItem } from "../google/tasks";
import type { Locale } from "../i18n/locale";
import {
	alice,
	bob,
	mallory,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { ChatUser } from "../types";
import type { AgendaCalendar, AgendaTasks } from "./agenda";
import {
	handleNotice,
	NOTICE_KIND,
	noticePayload,
	rescheduleLapsedNotices,
} from "./notices";
import { MAX_SEND_RETRIES } from "./retry";
import { NoticeStore } from "./store";

/** Unix epoch milliseconds of a JST wall-clock time. */
function jst(
	year: number,
	month: number,
	day: number,
	hour = 0,
	minute = 0,
): number {
	return Date.UTC(year, month - 1, day, hour - 9, minute);
}

/** A timed event of December 2026 between two JST times, as `listEvents` returns it. */
function timed(
	title: string,
	start: number,
	end: number,
	extra: Partial<AgendaEvent> = {},
): AgendaEvent {
	return {
		id: title,
		calendarId: "primary",
		title,
		organizerSelf: true,
		attendeeCount: 0,
		...extra,
		allDay: false,
		start,
		end,
	} as AgendaEvent;
}

function allDayEvent(title: string, startDate: string, endDate: string) {
	return {
		id: title,
		calendarId: "primary",
		calendarName: "primary",
		calendarAccessRole: "owner",
		title,
		organizerSelf: true,
		attendeeCount: 0,
		allDay: true,
		startDate,
		endDate,
	} satisfies AgendaEvent;
}

/** A calendar that returns `events` to everyone, or `null` (no Google link) when given `null`. */
function agendaOf(events: AgendaEvent[] | null, truncated = false) {
	return {
		listEvents: vi.fn(
			async (
				_user: ChatUser,
				_range: { from: number; to: number },
				_limit: number,
			) =>
				events === null
					? null
					: { events, truncated, calendars: [], primaryOnly: false },
		),
	};
}

function task(title: string, due: string, completed = false): TaskItem {
	return { id: title, taskListId: "list", title, due, completed };
}

/** Records a morning agenda of alice's at 8:30 JST on weekdays, due at `at`. */
function agendaNotice(store: NoticeStore, at: number) {
	const notice = store.create({
		createdBy: alice,
		recipients: [alice],
		text: "朝の予定まとめ",
		content: "agenda",
		destination: "thread",
		onceAt: null,
		rule: "30 8 * * 1-5",
		nextAt: at,
	});
	store.scheduled(notice.id, at, "schedule-0");
	return notice;
}

const channel: ChatChannel = { platform: "slack", channelId: "C1" };

/** An all-day event on the JST day `day` of December 2026, as freeBusy reports it. */
function allDay(day: number): BusyInterval {
	return { start: jst(2026, 12, day), end: jst(2026, 12, day + 1) };
}

/**
 * A calendar where each user ID in `busy` is linked with those busy intervals, `"fails"` cannot be read, and
 * everyone else has no Google link.
 */
function calendarOf(busy: Record<string, BusyInterval[] | "fails">) {
	return {
		busyIntervals: vi.fn(async (user: ChatUser) => {
			const entry = busy[user.userId];
			if (entry === "fails") {
				throw new Error("Google is down");
			}
			return entry ?? null;
		}),
	};
}

function setup(
	input: {
		bound?: boolean;
		locale?: Locale;
		now?: number;
		calendar?: ReturnType<typeof calendarOf>;
		agenda?: AgendaCalendar;
		tasks?: AgendaTasks;
	} = {},
) {
	let now = input.now ?? jst(2026, 12, 11, 17);
	const store = new NoticeStore(threadDatabase(), () => now);
	const scheduled: { at: number; payload: NoticePayload }[] = [];
	let nextScheduleId = 1;
	const scheduleNotice = vi.fn(async (at: Date, payload: NoticePayload) => {
		scheduled.push({ at: at.getTime(), payload });
		return `schedule-${nextScheduleId++}`;
	});
	const posted: { to: string; markdown: string }[] = [];
	const post: NoticePoster = {
		thread: async (markdown) => {
			posted.push({ to: "thread", markdown });
		},
		channel: async (to, markdown) => {
			posted.push({ to: to.channelId, markdown });
		},
		posts: async () => {},
	};
	const handler = handleNotice({
		store,
		scheduleNotice,
		channel: async () => (input.bound === false ? null : channel),
		locale: () => input.locale ?? "ja",
		calendar: input.calendar,
		agenda: input.agenda,
		tasks: input.tasks,
		now: () => now,
	});
	const deliver = (id: number) => handler(noticePayload(id), post);
	return {
		store,
		scheduled,
		scheduleNotice,
		posted,
		post,
		handler,
		deliver,
		setNow: (at: number) => {
			now = at;
		},
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("handleNotice", () => {
	it("一度きりのものは依頼者のメンションと内容をスレッドに送り、それで終える", async () => {
		const { store, deliver, posted, scheduled } = setup();
		const at = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			text: "経費の締め",
			destination: "thread",
			onceAt: at,
			rule: null,
			nextAt: at,
		});
		store.scheduled(notice.id, at, "schedule-0");

		await deliver(notice.id);

		expect(posted).toEqual([
			{ to: "thread", markdown: "<@U1> リマインダー: 経費の締め" },
		]);
		expect(scheduled).toEqual([]);
		expect(store.get(notice.id)).toMatchObject({
			nextAt: null,
			scheduleId: null,
		});
		expect(store.active()).toEqual([]);
	});

	it("相手を選んだものは、相手全員をメンションして送る", async () => {
		const { store, deliver, posted } = setup();
		const at = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			recipients: [bob, mallory],
			text: "資料を送る",
			destination: "thread",
			onceAt: at,
			rule: null,
			nextAt: at,
		});

		await deliver(notice.id);

		expect(posted).toEqual([
			{ to: "thread", markdown: "<@U2> <@U9> リマインダー: 資料を送る" },
		]);
	});

	it("Google と連携している相手が全員不在なら送らず、誰かが戻る営業日の 9:00 に持ち越す", async () => {
		const calendar = calendarOf({ U2: [allDay(11)], U9: [allDay(11)] });
		const { store, deliver, posted, scheduled, setNow } = setup({ calendar });
		const at = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			recipients: [bob, mallory, alice],
			text: "資料を送る",
			destination: "thread",
			onceAt: at,
			rule: null,
			nextAt: at,
		});
		store.scheduled(notice.id, at, "schedule-0");

		await deliver(notice.id);

		expect(posted).toEqual([]);
		expect(calendar.busyIntervals).toHaveBeenCalledTimes(3);
		expect(scheduled).toEqual([
			{
				at: jst(2026, 12, 14, 9),
				payload: { kind: NOTICE_KIND, id: notice.id },
			},
		]);
		expect(store.get(notice.id)).toMatchObject({
			nextAt: jst(2026, 12, 14, 9),
			scheduleId: "schedule-1",
		});

		setNow(jst(2026, 12, 14, 9));
		await deliver(notice.id);

		expect(posted).toEqual([
			{
				to: "thread",
				markdown: "<@U2> <@U9> <@U1> リマインダー: 資料を送る",
			},
		]);
		expect(store.active()).toEqual([]);
	});

	it("持ち越した定期のものは、送った後は規則どおりの次の時刻を予約する", async () => {
		const calendar = calendarOf({ U2: [allDay(11)] });
		const { store, deliver, posted, scheduled, setNow } = setup({ calendar });
		const first = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			recipients: [bob],
			text: "週報",
			destination: "thread",
			onceAt: null,
			rule: "0 17 * * 5",
			nextAt: first,
		});

		await deliver(notice.id);
		setNow(jst(2026, 12, 14, 9));
		await deliver(notice.id);

		expect(posted).toHaveLength(1);
		expect(scheduled.map((entry) => entry.at)).toEqual([
			jst(2026, 12, 14, 9),
			jst(2026, 12, 18, 17),
		]);
	});

	it.each<[string, Record<string, BusyInterval[] | "fails">]>([
		["連携している相手の一人でも居れば", { U2: [allDay(11)], U9: [] }],
		["連携している相手が一人もいなければ", {}],
		["読めないカレンダーがあれば", { U2: [allDay(11)], U9: "fails" }],
	])("%s、持ち越さずに送る", async (_, busy) => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const calendar = calendarOf(busy);
		const { store, deliver, posted, scheduled } = setup({ calendar });
		const at = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			recipients: [bob, mallory],
			text: "資料を送る",
			destination: "thread",
			onceAt: at,
			rule: null,
			nextAt: at,
		});

		await deliver(notice.id);

		expect(posted).toEqual([
			{ to: "thread", markdown: "<@U2> <@U9> リマインダー: 資料を送る" },
		]);
		expect(scheduled).toEqual([]);
		expect(store.active()).toEqual([]);
	});

	it("定期のものは送るたびに次の時刻を予約し直す", async () => {
		const { store, deliver, posted, scheduled, setNow } = setup();
		const first = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			text: "週報",
			destination: "thread",
			onceAt: null,
			rule: "0 17 * * 5",
			nextAt: first,
		});
		store.scheduled(notice.id, first, "schedule-0");

		await deliver(notice.id);
		expect(scheduled).toEqual([
			{
				at: jst(2026, 12, 18, 17),
				payload: { kind: NOTICE_KIND, id: notice.id },
			},
		]);
		expect(store.get(notice.id)).toMatchObject({
			nextAt: jst(2026, 12, 18, 17),
			scheduleId: "schedule-1",
		});

		setNow(jst(2026, 12, 18, 17));
		await deliver(notice.id);
		expect(scheduled.map((entry) => entry.at)).toEqual([
			jst(2026, 12, 18, 17),
			jst(2026, 12, 25, 17),
		]);
		expect(store.get(notice.id)).toMatchObject({
			nextAt: jst(2026, 12, 25, 17),
			scheduleId: "schedule-2",
		});
		expect(posted).toHaveLength(2);
	});

	it("遅れて届いた定期のものは、過ぎた分をまとめて送らず今より後の時刻を予約する", async () => {
		const { store, deliver, posted, scheduled } = setup({
			now: jst(2026, 12, 9, 12),
		});
		const missed = jst(2026, 12, 7, 9);
		const notice = store.create({
			createdBy: alice,
			text: "朝会",
			destination: "thread",
			onceAt: null,
			rule: "0 9 * * *",
			nextAt: missed,
		});
		store.scheduled(notice.id, missed, "schedule-0");

		await deliver(notice.id);

		expect(posted).toHaveLength(1);
		expect(scheduled.map((entry) => entry.at)).toEqual([jst(2026, 12, 10, 9)]);
	});

	it("取り消したものが届いても送らない", async () => {
		const { store, deliver, posted, scheduled } = setup();
		const at = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			text: "週報",
			destination: "thread",
			onceAt: null,
			rule: "0 17 * * 5",
			nextAt: at,
		});
		store.scheduled(notice.id, at, "schedule-0");
		store.cancel(notice.id);

		await deliver(notice.id);

		expect(posted).toEqual([]);
		expect(scheduled).toEqual([]);
	});

	it("送っている間に取り消されたら、次を予約しない", async () => {
		const { store, scheduled, scheduleNotice, handler } = setup();
		const at = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			text: "週報",
			destination: "thread",
			onceAt: null,
			rule: "0 17 * * 5",
			nextAt: at,
		});
		store.scheduled(notice.id, at, "schedule-0");

		await handler(noticePayload(notice.id), {
			thread: async () => {
				store.cancel(notice.id);
			},
			channel: async () => {},
			posts: async () => {},
		});

		expect(scheduleNotice).not.toHaveBeenCalled();
		expect(scheduled).toEqual([]);
		expect(store.get(notice.id)?.cancelledAt).not.toBeNull();
	});

	it("もう次の時刻へ進んだものの古い予約が届いても、二度は送らない", async () => {
		const { store, deliver, posted } = setup();
		const at = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			text: "週報",
			destination: "thread",
			onceAt: null,
			rule: "0 17 * * 5",
			nextAt: at,
		});
		store.scheduled(notice.id, at, "schedule-0");

		await deliver(notice.id);
		await deliver(notice.id);

		expect(posted).toHaveLength(1);
	});

	it("チャンネル宛てはチャンネルの一番上に送る", async () => {
		const { store, deliver, posted } = setup({ locale: "en" });
		const at = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			text: "Submit expenses",
			destination: "channel",
			onceAt: at,
			rule: null,
			nextAt: at,
		});

		await deliver(notice.id);

		expect(posted).toEqual([
			{ to: "C1", markdown: "<@U1> Reminder: Submit expenses" },
		]);
	});

	it("チャンネルの紐付けが外れていたらスレッドに送る", async () => {
		const { store, deliver, posted } = setup({ bound: false });
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const at = jst(2026, 12, 11, 17);
		const notice = store.create({
			createdBy: alice,
			text: "経費の締め",
			destination: "channel",
			onceAt: at,
			rule: null,
			nextAt: at,
		});

		await deliver(notice.id);

		expect(posted.map((entry) => entry.to)).toEqual(["thread"]);
	});

	describe("送れなかったとき", () => {
		const minute = 60 * 1000;
		const failing: NoticePoster = {
			thread: async () => {
				throw new Error("chat is down");
			},
			channel: async () => {
				throw new Error("chat is down");
			},
			posts: async () => {
				throw new Error("chat is down");
			},
		};

		/** Wakes the reminder's latest schedule up at its time, as the Agent would. */
		async function wakeLatest(
			context: ReturnType<typeof setup>,
			post: NoticePoster,
		) {
			const latest = context.scheduled.at(-1);
			if (latest === undefined) {
				throw new Error("nothing is scheduled");
			}
			context.setNow(latest.at);
			await context.handler(latest.payload, post);
		}

		it("定期のものが 3 回続けて送れなくても、間隔を広げて送り直しを予約し、通れば届けて次の回を予約する", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const context = setup();
			const { store, scheduled, posted, handler, post } = context;
			const at = jst(2026, 12, 11, 17);
			const notice = store.create({
				createdBy: alice,
				text: "週報",
				destination: "thread",
				onceAt: null,
				rule: "0 17 * * 5",
				nextAt: at,
			});
			store.scheduled(notice.id, at, "schedule-0");

			await handler(noticePayload(notice.id), failing);
			await wakeLatest(context, failing);
			await wakeLatest(context, failing);

			expect(scheduled).toEqual([
				{
					at: at + 5 * minute,
					payload: { kind: NOTICE_KIND, id: notice.id, attempt: 1 },
				},
				{
					at: at + 15 * minute,
					payload: { kind: NOTICE_KIND, id: notice.id, attempt: 2 },
				},
				{
					at: at + 35 * minute,
					payload: { kind: NOTICE_KIND, id: notice.id, attempt: 3 },
				},
			]);
			expect(store.get(notice.id)).toMatchObject({
				nextAt: at + 35 * minute,
				scheduleId: "schedule-3",
			});
			expect(posted).toEqual([]);

			await wakeLatest(context, post);

			expect(posted).toEqual([
				{ to: "thread", markdown: "<@U1> リマインダー: 週報" },
			]);
			expect(scheduled.at(-1)).toEqual({
				at: jst(2026, 12, 18, 17),
				payload: { kind: NOTICE_KIND, id: notice.id },
			});
			expect(store.get(notice.id)).toMatchObject({
				nextAt: jst(2026, 12, 18, 17),
				scheduleId: "schedule-4",
			});
		});

		it("一度きりのものも送り直しを予約し、通れば届けて終える", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const context = setup();
			const { store, scheduled, posted, handler, post } = context;
			const at = jst(2026, 12, 11, 17);
			const notice = store.create({
				createdBy: alice,
				text: "経費の締め",
				destination: "channel",
				onceAt: at,
				rule: null,
				nextAt: at,
			});
			store.scheduled(notice.id, at, "schedule-0");

			await handler(noticePayload(notice.id), failing);

			expect(scheduled).toEqual([
				{
					at: at + 5 * minute,
					payload: { kind: NOTICE_KIND, id: notice.id, attempt: 1 },
				},
			]);
			expect(store.active().map((entry) => entry.id)).toEqual([notice.id]);

			await wakeLatest(context, post);

			expect(posted).toEqual([
				{ to: "C1", markdown: "<@U1> リマインダー: 経費の締め" },
			]);
			expect(store.active()).toEqual([]);
		});

		it("送り直しが次の回に届くなら、その回はあきらめて次の回を予約する", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const { store, scheduled, handler } = setup({
				now: jst(2026, 12, 11, 9),
			});
			const at = jst(2026, 12, 11, 9);
			const notice = store.create({
				createdBy: alice,
				text: "朝会",
				destination: "thread",
				onceAt: null,
				rule: "*/5 * * * *",
				nextAt: at,
			});
			store.scheduled(notice.id, at, "schedule-0");

			await handler(noticePayload(notice.id), failing);

			expect(scheduled).toEqual([
				{
					at: at + 5 * minute,
					payload: { kind: NOTICE_KIND, id: notice.id },
				},
			]);
		});

		it("送り直しを使い切ったら、定期のものは次の回を予約し、一度きりのものは終える", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const { store, scheduled, handler } = setup();
			const at = jst(2026, 12, 11, 17);
			const weekly = store.create({
				createdBy: alice,
				text: "週報",
				destination: "thread",
				onceAt: null,
				rule: "0 17 * * 5",
				nextAt: at,
			});
			const once = store.create({
				createdBy: alice,
				text: "経費の締め",
				destination: "thread",
				onceAt: at,
				rule: null,
				nextAt: at,
			});

			await handler(noticePayload(weekly.id, MAX_SEND_RETRIES), failing);
			await handler(noticePayload(once.id, MAX_SEND_RETRIES), failing);

			expect(scheduled).toEqual([
				{
					at: jst(2026, 12, 18, 17),
					payload: { kind: NOTICE_KIND, id: weekly.id },
				},
			]);
			expect(store.active().map((entry) => entry.id)).toEqual([weekly.id]);
		});

		it("送り直しを予約できなければ投げて、表は変えない", async () => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { store, handler, scheduleNotice } = setup();
			const at = jst(2026, 12, 11, 17);
			const notice = store.create({
				createdBy: alice,
				text: "週報",
				destination: "thread",
				onceAt: null,
				rule: "0 17 * * 5",
				nextAt: at,
			});
			store.scheduled(notice.id, at, "schedule-0");
			scheduleNotice.mockRejectedValueOnce(new Error("storage is down"));

			await expect(handler(noticePayload(notice.id), failing)).rejects.toThrow(
				"storage is down",
			);

			expect(store.get(notice.id)).toMatchObject({
				nextAt: at,
				scheduleId: "schedule-0",
			});
		});
	});

	it.each<[string, NoticePayload]>([
		["id の無い payload", { kind: NOTICE_KIND }],
		["無いリマインダー", { kind: NOTICE_KIND, id: 99 }],
	])("%s は投げずに捨てる", async (_, payload) => {
		const { handler, post, posted } = setup();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await expect(handler(payload, post)).resolves.toBe(undefined);

		expect(posted).toEqual([]);
		expect(warn).toHaveBeenCalledOnce();
	});
});

describe("handleNotice の朝の予定まとめ", () => {
	// Friday, December 11, 2026, 8:30 JST.
	const FRIDAY = jst(2026, 12, 11, 8, 30);

	it("その日の予定を終日のものから時間順に、Meet のリンクと重なりの印をつけて本人へのメンションつきで送る", async () => {
		const agenda = agendaOf([
			timed("レビュー", jst(2026, 12, 11, 13), jst(2026, 12, 11, 14)),
			timed("1on1", jst(2026, 12, 11, 10, 30), jst(2026, 12, 11, 11, 30)),
			timed("定例", jst(2026, 12, 11, 10), jst(2026, 12, 11, 11), {
				meetLink: "https://meet.google.com/abc-defg-hij",
			}),
			allDayEvent("休暇", "2026-12-11", "2026-12-12"),
			timed("断った会議", jst(2026, 12, 11, 15), jst(2026, 12, 11, 16), {
				myResponse: "declined",
			}),
		]);
		const { store, deliver, posted, scheduled } = setup({
			now: FRIDAY,
			agenda,
		});
		const notice = agendaNotice(store, FRIDAY);

		await deliver(notice.id);

		expect(agenda.listEvents).toHaveBeenCalledWith(
			alice,
			{ from: jst(2026, 12, 11), to: jst(2026, 12, 12) },
			50,
		);
		expect(posted).toEqual([
			{
				to: "thread",
				markdown: [
					"<@U1> 2026年12月11日(金) の予定です",
					"- 終日 休暇",
					"- 10:00–11:00 定例（Meet: https://meet.google.com/abc-defg-hij） ⚠️ 重なりあり",
					"- 10:30–11:30 1on1 ⚠️ 重なりあり",
					"- 13:00–14:00 レビュー",
				].join("\n"),
			},
		]);
		expect(scheduled).toEqual([
			{
				at: jst(2026, 12, 14, 8, 30),
				payload: { kind: NOTICE_KIND, id: notice.id },
			},
		]);
		expect(store.get(notice.id)).toMatchObject({
			nextAt: jst(2026, 12, 14, 8, 30),
			scheduleId: "schedule-1",
		});
	});

	it("日本の休日には送らず、次の営業日の回を予約し直す", async () => {
		// Tuesday, December 29, 2026, in the year-end break that lasts to January 3.
		const at = jst(2026, 12, 29, 8, 30);
		const agenda = agendaOf([]);
		const { store, deliver, posted, scheduled } = setup({ now: at, agenda });
		const notice = agendaNotice(store, at);

		await deliver(notice.id);

		expect(posted).toEqual([]);
		expect(agenda.listEvents).not.toHaveBeenCalled();
		expect(scheduled.map((entry) => entry.at)).toEqual([
			jst(2027, 1, 4, 8, 30),
		]);
		expect(store.get(notice.id)).toMatchObject({
			nextAt: jst(2027, 1, 4, 8, 30),
			scheduleId: "schedule-1",
		});
	});

	it("営業日の後が休日なら、その休日を飛ばして予約する", async () => {
		// Friday, January 8, 2027; Monday the 11th is Coming of Age Day.
		const at = jst(2027, 1, 8, 8, 30);
		const { store, deliver, scheduled } = setup({
			now: at,
			agenda: agendaOf([]),
		});
		const notice = agendaNotice(store, at);

		await deliver(notice.id);

		expect(scheduled.map((entry) => entry.at)).toEqual([
			jst(2027, 1, 12, 8, 30),
		]);
	});

	it("予定がない日は「今日の予定はありません」とだけ送る", async () => {
		const { store, deliver, posted } = setup({
			now: FRIDAY,
			agenda: agendaOf([]),
		});
		const notice = agendaNotice(store, FRIDAY);

		await deliver(notice.id);

		expect(posted).toEqual([
			{ to: "thread", markdown: "<@U1> 今日の予定はありません" },
		]);
	});

	it("Google と連携していない人には、予定の代わりに連携の案内を送り、次の回も予約する", async () => {
		const tasks = { dueTasks: vi.fn(async () => [task("週報", "2026-12-11")]) };
		const { store, deliver, posted, scheduled } = setup({
			now: FRIDAY,
			agenda: agendaOf(null),
			tasks,
		});
		const notice = agendaNotice(store, FRIDAY);

		await deliver(notice.id);

		expect(posted).toEqual([
			{
				to: "thread",
				markdown:
					"<@U1> 朝の予定まとめをお送りする時刻ですが、Google カレンダーを読めません。Google を、カレンダーの予定を読める許可付きで連携してください（「Google と連携して」と頼めます）",
			},
		]);
		expect(tasks.dueTasks).not.toHaveBeenCalled();
		expect(scheduled.map((entry) => entry.at)).toEqual([
			jst(2026, 12, 14, 8, 30),
		]);
	});

	it("tasks があれば、期限が今日以前で終わっていない ToDo を期限順に後ろへ並べる", async () => {
		const tasks = {
			dueTasks: vi.fn(async () => [
				task("週報", "2026-12-11"),
				task("来週の準備", "2026-12-14"),
				task("済んだもの", "2026-12-01", true),
				task("経費精算", "2026-12-10"),
			]),
		};
		const { store, deliver, posted } = setup({
			now: FRIDAY,
			agenda: agendaOf([
				timed("定例", jst(2026, 12, 11, 10), jst(2026, 12, 11, 11)),
			]),
			tasks,
		});
		const notice = agendaNotice(store, FRIDAY);

		await deliver(notice.id);

		expect(tasks.dueTasks).toHaveBeenCalledWith(alice, "2026-12-11");
		expect(posted.map((entry) => entry.markdown)).toEqual([
			[
				"<@U1> 2026年12月11日(金) の予定です",
				"- 10:00–11:00 定例",
				"",
				"ToDo",
				"- 経費精算（期限 12/10）",
				"- 週報（期限 12/11）",
			].join("\n"),
		]);
	});

	it("ToDo が読めなければ予定だけを送る", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { store, deliver, posted } = setup({
			now: FRIDAY,
			agenda: agendaOf([]),
			tasks: {
				dueTasks: async () => {
					throw new Error("Google Tasks is down");
				},
			},
		});
		const notice = agendaNotice(store, FRIDAY);

		await deliver(notice.id);

		expect(posted.map((entry) => entry.markdown)).toEqual([
			"<@U1> 今日の予定はありません",
		]);
	});

	it("カレンダーが読めなければその旨を送り、次の回を予約する", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { store, deliver, posted, scheduled } = setup({
			now: FRIDAY,
			agenda: {
				listEvents: async () => {
					throw new GoogleCalendarAgendaError("Google is down");
				},
			},
		});
		const notice = agendaNotice(store, FRIDAY);

		await deliver(notice.id);

		expect(posted.map((entry) => entry.markdown)).toEqual([
			"<@U1> Google カレンダーの予定を読めませんでした。今日の予定は Google カレンダーで確かめてください",
		]);
		expect(scheduled).toHaveLength(1);
	});

	it("不在の判定では持ち越さず、その日の予定を送る", async () => {
		const calendar = calendarOf({ U1: [allDay(11)] });
		const { store, deliver, posted, scheduled } = setup({
			now: FRIDAY,
			calendar,
			agenda: agendaOf([allDayEvent("休暇", "2026-12-11", "2026-12-12")]),
		});
		const notice = agendaNotice(store, FRIDAY);

		await deliver(notice.id);

		expect(calendar.busyIntervals).not.toHaveBeenCalled();
		expect(posted.map((entry) => entry.markdown)).toEqual([
			"<@U1> 2026年12月11日(金) の予定です\n- 終日 休暇",
		]);
		expect(scheduled.map((entry) => entry.at)).toEqual([
			jst(2026, 12, 14, 8, 30),
		]);
	});

	it("英語のスレッドでは英語で送る", async () => {
		const { store, deliver, posted } = setup({
			now: FRIDAY,
			locale: "en",
			agenda: agendaOf([
				timed("Standup", jst(2026, 12, 11, 9), jst(2026, 12, 11, 9, 15)),
			]),
		});
		const notice = agendaNotice(store, FRIDAY);

		await deliver(notice.id);

		expect(posted.map((entry) => entry.markdown)).toEqual([
			"<@U1> Your agenda for Fri, Dec 11, 2026\n- 09:00–09:15 Standup",
		]);
	});
});

describe("rescheduleLapsedNotices", () => {
	it("予約の無いものを、時刻が過ぎていれば今に、まだ先ならその時刻に予約し直し、予約の残るものと終わったものは触らない", async () => {
		const now = jst(2026, 12, 11, 17);
		const store = new NoticeStore(threadDatabase(), () => now);
		const lapsed = store.create({
			createdBy: alice,
			text: "週報",
			destination: "thread",
			onceAt: null,
			rule: "0 17 * * 5",
			nextAt: jst(2026, 12, 4, 17),
		});
		store.scheduled(lapsed.id, jst(2026, 12, 4, 17), "dropped");
		const unscheduled = store.create({
			createdBy: alice,
			text: "経費の締め",
			destination: "thread",
			onceAt: jst(2026, 12, 12, 9),
			rule: null,
			nextAt: jst(2026, 12, 12, 9),
		});
		const alive = store.create({
			createdBy: alice,
			text: "朝会",
			destination: "thread",
			onceAt: jst(2026, 12, 12, 9),
			rule: null,
			nextAt: jst(2026, 12, 12, 9),
		});
		store.scheduled(alive.id, jst(2026, 12, 12, 9), "alive");
		const done = store.create({
			createdBy: alice,
			text: "終わったもの",
			destination: "thread",
			onceAt: jst(2026, 12, 1, 9),
			rule: null,
			nextAt: jst(2026, 12, 1, 9),
		});
		store.finished(done.id);
		const scheduleNotice = vi.fn(
			async (_at: Date, payload: NoticePayload) => `again-${payload.id}`,
		);

		const rescheduled = await rescheduleLapsedNotices({
			store,
			scheduleNotice,
			hasSchedule: async (scheduleId) => scheduleId === "alive",
			now: () => now,
		});

		expect(rescheduled).toEqual([lapsed.id, unscheduled.id]);
		expect(scheduleNotice.mock.calls).toEqual([
			[new Date(now), { kind: NOTICE_KIND, id: lapsed.id }],
			[
				new Date(jst(2026, 12, 12, 9)),
				{ kind: NOTICE_KIND, id: unscheduled.id },
			],
		]);
		expect(store.get(lapsed.id)).toMatchObject({
			nextAt: now,
			scheduleId: `again-${lapsed.id}`,
		});
		expect(store.get(alive.id)?.scheduleId).toBe("alive");
		expect(store.get(done.id)?.nextAt).toBeNull();
	});
});
