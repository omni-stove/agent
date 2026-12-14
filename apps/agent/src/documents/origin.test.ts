import { describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser } from "../types";
import {
	documentOriginOf,
	originBlock,
	originText,
	requesterLabel,
	threadUrlOf,
} from "./origin";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const THREAD_URL = "https://slack.com/archives/C0DEV/p1700000000000100";
const origin = { requesterName: "alice", threadUrl: THREAD_URL };

describe("documentOriginOf", () => {
	it("登録済みの依頼者の名前とスレッドのリンクを返す", async () => {
		const { db, sqlite } = fakeD1();
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U0ALICE', 'alice-gh', 0)",
			)
			.run();

		expect(
			await documentOriginOf({
				env: { DB: db },
				threadId: "slack:C0DEV:1700000000.000100",
				user: alice,
			}),
		).toEqual({ requesterName: "alice-gh", threadUrl: THREAD_URL });
	});

	it("DB が無ければ名前を、リンクにできないスレッドならリンクを null にする", async () => {
		expect(
			await documentOriginOf({ threadId: "unknown:thread", user: alice }),
		).toEqual({ requesterName: null, threadUrl: null });
	});
});

describe("threadUrlOf", () => {
	it("Slack のスレッド ID をパーマリンクにする", () => {
		expect(threadUrlOf("slack:C0DEV:1700000000.000100")).toBe(THREAD_URL);
	});
});

describe("requesterLabel", () => {
	it("名前、writer が知っている名前、プラットフォームと ID の順に使う", () => {
		expect(requesterLabel(origin, alice, "a@example.com")).toBe("alice");
		expect(
			requesterLabel(
				{ requesterName: " ", threadUrl: null },
				alice,
				"a@example.com",
			),
		).toBe("a@example.com");
		expect(
			requesterLabel({ requesterName: null, threadUrl: null }, alice),
		).toBe("slack U0ALICE");
	});
});

describe("originBlock", () => {
	it("作成・依頼者・元スレッドのリンクを斜体の 1 段落にする", () => {
		expect(originBlock("created", origin, "alice", "ja")).toEqual({
			type: "paragraph",
			content: [
				{
					type: "italic",
					children: [
						{ type: "text", text: "agent が作成 · 依頼: alice · " },
						{
							type: "link",
							url: THREAD_URL,
							children: [{ type: "text", text: "元スレッド" }],
						},
					],
				},
			],
		});
	});

	it("追記では「追記」と書き、スレッドが無ければリンクを省く", () => {
		expect(
			originBlock(
				"appended",
				{ requesterName: null, threadUrl: null },
				"bob",
				"en",
			),
		).toEqual({
			type: "paragraph",
			content: [
				{
					type: "italic",
					children: [
						{ type: "text", text: "Added by agent · Requested by bob" },
					],
				},
			],
		});
	});
});

describe("originText", () => {
	it("リンクを書き出した 1 行にする", () => {
		expect(originText("created", origin, "alice", "ja")).toBe(
			`agent が作成 · 依頼: alice · 元スレッド: ${THREAD_URL}`,
		);
		expect(originText("created", origin, "alice", "en")).toBe(
			`Created by agent · Requested by alice · Original thread: ${THREAD_URL}`,
		);
	});
});
