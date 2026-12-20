import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigChannelResolver } from "../channels/resolver";
import type { MessagesClient } from "../conversation/conversation";
import { fakeD1 } from "../d1.test-helper";
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import {
	noticePayload,
	PromptRequesterNotAllowedError,
} from "../notices/notices";
import { NoticeStore } from "../notices/store";
import {
	fakeGitHubOperations,
	fakeUsers,
	threadDatabase,
} from "../questions/thread.test-helper";
import { D1SettingsStore } from "../settings/store";
import type { ChatUser, Env, UnattendedRunInput } from "../types";
import { type NoticePoster, ThreadSession } from "./thread-session";

const CHANNEL = "C0DEV";
const THREAD_ID = `slack:${CHANNEL}:1700000000.000100`;
const alice: ChatUser = { platform: "slack", userId: "U1" };

/** A Messages API that answers each request with the next of `replies`, keeping the requests. */
function scripted(replies: Anthropic.Messages.ContentBlock[][]) {
	const requests: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
	const client: MessagesClient = {
		async create(params) {
			requests.push(structuredClone(params));
			const content = replies.shift();
			if (content === undefined) {
				throw new Error("no scripted response left");
			}
			return {
				id: `msg_${requests.length}`,
				type: "message",
				role: "assistant",
				model: params.model,
				stop_sequence: null,
				stop_reason: content.some((block) => block.type === "tool_use")
					? "tool_use"
					: "end_turn",
				usage: { input_tokens: 10, output_tokens: 5 },
				content,
			} as unknown as Anthropic.Messages.Message;
		},
	};
	return { client, requests };
}

function textBlock(text: string): Anthropic.Messages.ContentBlock {
	return { type: "text", text, citations: null };
}

function setup(
	options: {
		replies?: Anthropic.Messages.ContentBlock[][];
		member?: boolean;
	} = {},
) {
	const { db } = fakeD1();
	const run = threadDatabase();
	const api = scripted(options.replies ?? [[textBlock("雨です")]]);
	const metrics = fakeMetrics();
	const settings = new D1SettingsStore(db, () => 1_000);
	const membership = vi.fn(async () => options.member ?? true);
	const session = new ThreadSession({
		env: { DB: db } as unknown as Env,
		run,
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		messages: api.client,
		github: fakeGitHubOperations().github,
		users: fakeUsers(),
		settings,
		membership,
		channels: new ConfigChannelResolver({
			channels: [{ platform: "slack", channelId: CHANNEL, repo: "acme/app" }],
		}),
		channelLocale: () => "ja",
		usageLedger: metrics.usageLedger,
		now: () => 10_000,
	});
	const input: UnattendedRunInput = {
		requestedBy: alice,
		channelId: CHANNEL,
		threadId: THREAD_ID,
		prompt: "東京の今日の天気を調べて、雨なら知らせて",
		previousResult: null,
		trigger: "schedule",
	};
	return { run, api, metrics, settings, membership, session, input };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("ThreadSession.runUnattended", () => {
	it("頼んだ人として読み取りの tool だけで答え、費用を会話の分としてこのスレッドに記録する", async () => {
		const t = setup();
		const result = await t.session.runUnattended(t.input);

		expect(result).toBe("雨です");
		expect(t.membership).toHaveBeenCalledWith(alice);
		const tools = (t.api.requests[0]?.tools ?? []).map((tool) =>
			"name" in tool ? tool.name : null,
		);
		expect(tools).toContain("stay_silent");
		expect(tools).not.toContain("reminder");
		expect(tools).not.toContain("propose_plan");
		expect(t.metrics.usages).toEqual([
			expect.objectContaining({
				source: "conversation",
				threadId: THREAD_ID,
				repo: "acme/app",
				issueNumber: null,
			}),
		]);
	});

	it("stay_silent を呼べば null を返す", async () => {
		const t = setup({
			replies: [
				[
					{
						type: "tool_use",
						id: "toolu_1",
						name: "stay_silent",
						input: { reason: "晴れ" },
					} as Anthropic.Messages.ContentBlock,
				],
			],
		});
		expect(await t.session.runUnattended(t.input)).toBeNull();
	});

	it("頼んだ人が agent を使えなくなっていれば、実行せずに PromptRequesterNotAllowedError を投げる", async () => {
		const t = setup({ member: false });
		await expect(t.session.runUnattended(t.input)).rejects.toBeInstanceOf(
			PromptRequesterNotAllowedError,
		);
		expect(t.api.requests).toEqual([]);
	});

	it("チャンネルでリマインダーを止めていれば、定期の実行はせずに null を返す", async () => {
		const t = setup();
		vi.spyOn(console, "info").mockImplementation(() => {});
		await t.settings.setChannelDisabledTools(
			{ platform: "slack", channelId: CHANNEL },
			["reminders"],
			"U0ADMIN",
		);
		expect(await t.session.runUnattended(t.input)).toBeNull();
		expect(t.api.requests).toEqual([]);
	});

	it("チャンネルで API を止めていれば、API からの実行は投げる", async () => {
		const t = setup();
		await t.settings.setChannelDisabledTools(
			{ platform: "slack", channelId: CHANNEL },
			["api"],
			"U0ADMIN",
		);
		await expect(
			t.session.runUnattended({ ...t.input, trigger: "api" }),
		).rejects.toThrow(/API is turned off/);
		expect(t.api.requests).toEqual([]);
	});

	it("時刻になったプロンプトのリマインダーを実行し、結果をスレッドに知らせる", async () => {
		const t = setup();
		const store = new NoticeStore(t.run, () => 1_000);
		const notice = store.create({
			timeZone: "Asia/Tokyo",
			createdBy: alice,
			text: t.input.prompt,
			content: "prompt",
			destination: "thread",
			onceAt: 5_000,
			rule: null,
			nextAt: 5_000,
		});
		const posted: string[] = [];
		const post: NoticePoster = {
			thread: async (markdown) => {
				posted.push(markdown);
			},
			channel: async () => {
				throw new Error("not the channel");
			},
			posts: async () => {
				throw new Error("not posts");
			},
		};

		await t.session.receiveNotice(noticePayload(notice.id), post);

		expect(posted).toEqual(["雨です"]);
		expect(store.get(notice.id)?.lastResult).toBe("雨です");
	});
});
