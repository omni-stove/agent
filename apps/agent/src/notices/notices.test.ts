import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoticePayload, NoticePoster } from "../agents/thread-session";
import type { ChatChannel } from "../channels/resolver";
import type { BusyInterval } from "../google/calendar";
import type { Locale } from "../i18n/locale";
import {
	alice,
	bob,
	mallory,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { ChatUser } from "../types";
import { handleNotice, NOTICE_KIND, noticePayload } from "./notices";
import { NoticeStore } from "./store";

/** Unix epoch milliseconds of a JST wall-clock time. */
function jst(year: number, month: number, day: number, hour = 0): number {
	return Date.UTC(year, month - 1, day, hour - 9);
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
	};
	const handler = handleNotice({
		store,
		scheduleNotice,
		channel: async () => (input.bound === false ? null : channel),
		locale: () => input.locale ?? "ja",
		calendar: input.calendar,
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

	it("送れなかったら投げて、表は変えずに送り直させる", async () => {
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

		await expect(
			handler(noticePayload(notice.id), {
				thread: async () => {
					throw new Error("chat is down");
				},
				channel: async () => {},
			}),
		).rejects.toThrow("chat is down");

		expect(scheduleNotice).not.toHaveBeenCalled();
		expect(store.get(notice.id)).toMatchObject({
			nextAt: at,
			scheduleId: "schedule-0",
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
