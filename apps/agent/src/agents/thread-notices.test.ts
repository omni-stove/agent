import { afterEach, describe, expect, it, vi } from "vitest";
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

		await expect(session.receiveNotice(payload, post)).resolves.toBe(
			undefined,
		);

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

	it("同じ kind に2つ目の handler は登録させない", () => {
		const { session } = setup();
		session.handleNotices("reminder", async () => {});

		expect(() => session.handleNotices("reminder", async () => {})).toThrow(
			/already/,
		);
	});
});
