import { afterEach, describe, expect, it, vi } from "vitest";
import { BOOKING_REMINDER_KIND } from "../bookings/reminder";
import { NOTICE_KIND, noticePayload } from "../notices/notices";
import { NoticeStore } from "../notices/store";
import { THREAD_ID, threadDatabase } from "../questions/thread.test-helper";
import type { Env } from "../types";
import {
	type NoticeHandler,
	type NoticePoster,
	ThreadSession,
} from "./thread-session";

function setup() {
	const session = new ThreadSession({
		env: {} as Env,
		run: threadDatabase(),
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
	});
	const posted: string[] = [];
	const post: NoticePoster = {
		thread: async (markdown) => {
			posted.push(markdown);
		},
		channel: async (channel, markdown) => {
			posted.push(`${channel.channelId}: ${markdown}`);
		},
		posts: async () => {
			throw new Error("not posts");
		},
	};
	return { session, post, posted };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("ThreadSession.receiveNotice", () => {
	it("登録した kind の handler に payload と投稿先を渡す", async () => {
		const { session, post, posted } = setup();
		const handler = vi.fn<NoticeHandler>(async (payload, to) => {
			await to.thread(String(payload.text));
			await to.channel({ platform: "slack", channelId: "C1" }, "朝");
		});
		session.handleNotices("reminder", handler);

		await session.receiveNotice({ kind: "reminder", text: "経費" }, post);

		expect(handler).toHaveBeenCalledWith(
			{ kind: "reminder", text: "経費" },
			post,
		);
		expect(posted).toEqual(["経費", "C1: 朝"]);
	});

	it.each<[string, unknown]>([
		["知らない kind", { kind: "meeting", id: 1 }],
		["kind の無い payload", { id: 1 }],
		["オブジェクトでない payload", "reminder"],
	])("%s は投げずに捨て、ログに残す", async (_, payload) => {
		const { session, post, posted } = setup();
		const handler = vi.fn<NoticeHandler>(async () => {});
		session.handleNotices("reminder", handler);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await expect(session.receiveNotice(payload, post)).resolves.toBe(undefined);

		expect(handler).not.toHaveBeenCalled();
		expect(posted).toEqual([]);
		expect(warn).toHaveBeenCalledOnce();
	});

	it("handler が投げたら投げ返し、予約に送り直させる", async () => {
		const { session, post } = setup();
		session.handleNotices("reminder", async () => {
			throw new Error("chat is down");
		});

		await expect(
			session.receiveNotice({ kind: "reminder" }, post),
		).rejects.toThrow("chat is down");
	});

	it("reminder の set のリマインダー（notice）は最初から受け取り、メンションつきでスレッドに知らせる", async () => {
		const run = threadDatabase();
		const store = new NoticeStore(run, () => 1_000);
		const notice = store.create({
			timeZone: "Asia/Tokyo",
			createdBy: { platform: "slack", userId: "U0ALICE" },
			text: "請求書を送る",
			destination: "thread",
			onceAt: 5_000,
			rule: null,
			nextAt: 5_000,
		});
		const session = new ThreadSession({
			env: {} as Env,
			run,
			threadId: THREAD_ID,
			schedule: async () => {},
			scheduleNotice: async () => "notice",
			cancelNotice: async () => false,
			now: () => 10_000,
		});
		const posted: string[] = [];

		await session.receiveNotice(noticePayload(notice.id), {
			thread: async (markdown) => {
				posted.push(markdown);
			},
			channel: async () => {
				throw new Error("not the channel");
			},
			posts: async () => {
				throw new Error("not posts");
			},
		});

		expect(posted).toHaveLength(1);
		expect(posted[0]).toContain("<@U0ALICE>");
		expect(posted[0]).toContain("請求書を送る");
		expect(store.get(notice.id)?.nextAt).toBe(null);
	});

	it("予約の前日の知らせ（booking_reminder）も最初から受け取り、スレッドに無い予約には何も投稿しない", async () => {
		const { session, post, posted } = setup();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await session.receiveNotice(
			{ kind: BOOKING_REMINDER_KIND, bookingId: "missing" },
			post,
		);

		expect(posted).toEqual([]);
		expect(warn).not.toHaveBeenCalled();
		expect(() =>
			session.handleNotices(BOOKING_REMINDER_KIND, async () => {}),
		).toThrow(/already/);
		expect(() => session.handleNotices(NOTICE_KIND, async () => {})).toThrow(
			/already/,
		);
	});

	it("同じ kind に2つ目の handler は登録させない", () => {
		const { session } = setup();
		session.handleNotices("reminder", async () => {});

		expect(() => session.handleNotices("reminder", async () => {})).toThrow(
			/already/,
		);
	});
});
