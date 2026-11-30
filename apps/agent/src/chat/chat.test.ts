import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ConversationReply,
	ConversationTurn,
} from "../conversation/conversation";
import {
	ChatIngress,
	type ChatMessage,
	type ChatThread,
	parseThreadId,
	stripLeadingMention,
	type ThreadHandle,
	TURN_FAILED_REPLY,
} from "./ingress";
import { verifySlackSignature } from "./slack-signature";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("verifySlackSignature", () => {
	const secret = "signing-secret";
	const now = () => 1_700_000_000_000;
	const body = new TextEncoder().encode('{"type":"url_verification"}');
	const sign = (timestamp: string, key = secret) =>
		`v0=${createHmac("sha256", key)
			.update(`v0:${timestamp}:`)
			.update(body)
			.digest("hex")}`;

	it("正しい署名と5分以内の時刻なら通す", async () => {
		const timestamp = "1700000000";
		expect(
			await verifySlackSignature({
				secret,
				timestamp,
				signature: sign(timestamp),
				body,
				now,
			}),
		).toBe(true);
	});

	it.each([
		["鍵が違う", "1700000000", (ts: string) => sign(ts, "other")],
		["5分より古い", "1699999699", (ts: string) => sign(ts)],
		["5分より先", "1700000301", (ts: string) => sign(ts)],
		["v0= が無い", "1700000000", (ts: string) => sign(ts).slice(3)],
		["時刻が数でない", "soon", (ts: string) => sign(ts)],
	])("%s なら通さない", async (_, timestamp, signature) => {
		expect(
			await verifySlackSignature({
				secret,
				timestamp,
				signature: signature(timestamp),
				body,
				now,
			}),
		).toBe(false);
	});

	it("ヘッダが無い・secret が空なら通さない", async () => {
		const timestamp = "1700000000";
		expect(
			await verifySlackSignature({
				secret,
				timestamp: undefined,
				signature: undefined,
				body,
				now,
			}),
		).toBe(false);
		expect(
			await verifySlackSignature({
				secret: "",
				timestamp,
				signature: sign(timestamp, ""),
				body,
				now,
			}),
		).toBe(false);
	});
});

describe("parseThreadId", () => {
	it("Slack のスレッド ID からチャンネルとスレッドへのリンクを作る", () => {
		expect(parseThreadId("slack:C0DEV:1700000000.000100")).toEqual({
			channel: { platform: "slack", channelId: "C0DEV" },
			url: "https://slack.com/archives/C0DEV/p1700000000000100",
		});
	});

	const unreadable = [
		"teams:C0DEV:1",
		"slack:C0DEV",
		"slack::1700000000.000100",
	];
	it.each(unreadable)("%s は読めない", (threadId) => {
		expect(parseThreadId(threadId)).toBe(null);
	});
});

describe("stripLeadingMention", () => {
	it("先頭のメンションだけを外し、後のメンションは残す", () => {
		expect(stripLeadingMention("<@U0AGENT> <@U0TARO> を登録して")).toBe(
			"<@U0TARO> を登録して",
		);
		expect(stripLeadingMention("@agent 直して")).toBe("直して");
		expect(stripLeadingMention("直して")).toBe("直して");
	});
});

describe("ChatIngress", () => {
	const threadId = "slack:C0DEV:1700000000.000100";

	function setup(
		converse: (turn: ConversationTurn) => Promise<ConversationReply>,
	) {
		const turns: ConversationTurn[] = [];
		const posted: string[] = [];
		const handle: ThreadHandle = {
			async converse(turn) {
				turns.push(turn);
				return converse(turn);
			},
			pressQuestionButton: async () => ({ kind: "unregistered" }),
			receivePlannerResult: async () => [],
		};
		const ingress = new ChatIngress({
			threads: async () => handle,
			poster: () => ({ postMessage: async () => undefined }),
		});
		let subscribed = false;
		const thread: ChatThread = {
			id: threadId,
			post: async (message) => {
				posted.push(message.markdown);
			},
			subscribe: async () => {
				subscribed = true;
			},
		};
		return {
			ingress,
			thread,
			turns,
			posted,
			subscribed: () => subscribed,
		};
	}

	const post = (userId: string, text: string, isMe = false): ChatMessage => ({
		text,
		author: { userId, isMe },
	});

	it("メンションでスレッドを購読し、メンションを外した投稿を1ターンとして答える", async () => {
		const t = setup(async () => ({ text: "了解です", toolCalls: [] }));
		await t.ingress.mention(t.thread, post("U1", "<@U0AGENT> 直して"));
		expect(t.subscribed()).toBe(true);
		expect(t.turns).toEqual([
			{
				threadId,
				threadUrl: "https://slack.com/archives/C0DEV/p1700000000000100",
				channel: { platform: "slack", channelId: "C0DEV" },
				user: { platform: "slack", userId: "U1" },
				posts: ["直して"],
			},
		]);
		expect(t.posted).toEqual(["了解です"]);
	});

	it("burst でまとめられた投稿は、同じ人の続きを1ターンにし、agent 自身の投稿は除く", async () => {
		const t = setup(async (turn) => ({
			text: `${turn.user.userId}: ${turn.posts.join(" / ")}`,
			toolCalls: [],
		}));
		await t.ingress.message(t.thread, post("U2", "三つ目"), {
			skipped: [
				post("U1", "一つ目"),
				post("U1", "二つ目"),
				post("U0AGENT", "agent の返事", true),
			],
		});
		expect(t.posted).toEqual(["U1: 一つ目 / 二つ目", "U2: 三つ目"]);
	});

	it("返す文が無ければ投稿しない", async () => {
		const t = setup(async () => ({ text: null, toolCalls: [] }));
		await t.ingress.message(t.thread, post("U1", "ありがとう"));
		expect(t.posted).toEqual([]);
	});

	it("ターンが失敗したら、決まった文をスレッドに返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const t = setup(async () => {
			throw new Error("D1 is down");
		});
		await t.ingress.message(t.thread, post("U1", "直して"));
		expect(t.posted).toEqual([TURN_FAILED_REPLY]);
	});
});
