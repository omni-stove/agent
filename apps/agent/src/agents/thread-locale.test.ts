import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChatChannel, ConfigChannelResolver } from "../channels/resolver";
import type { MessagesClient } from "../conversation/conversation";
import { conversationWords } from "../conversation/conversation-messages";
import { fakeD1 } from "../d1.test-helper";
import type { Locale } from "../i18n/locale";
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	THREAD_ID,
	threadDatabase,
} from "../questions/thread.test-helper";
import { D1SettingsStore } from "../settings/store";
import { D1UserSettingsStore } from "../settings/user-settings";
import type { Env } from "../types";
import { ThreadSession } from "./thread-session";

const CHANNEL = { platform: "slack", channelId: "C1" } as const;

/** A Messages API that refuses every turn, so that the reply is the conversation's fixed text in the thread's language. */
function refusingMessages(): MessagesClient {
	return {
		async create(params) {
			return {
				id: "msg_1",
				type: "message",
				role: "assistant",
				model: params.model,
				content: [],
				stop_reason: "refusal",
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
			} as unknown as Anthropic.Messages.Message;
		},
	};
}

/** A thread's real {@link ThreadSession}, in a channel whose binding names the language `channel`. */
function setup(channel: Locale | null) {
	const metrics = fakeMetrics();
	const channelLocale = vi.fn((_: ChatChannel): Locale | null => channel);
	const session = new ThreadSession({
		env: {} as Env,
		run: threadDatabase(),
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		github: fakeGitHubOperations().github,
		messages: refusingMessages(),
		users: fakeUsers(),
		settings: new D1SettingsStore(fakeD1().db),
		userSettings: new D1UserSettingsStore(fakeD1().db),
		channels: new ConfigChannelResolver({
			channels: [{ ...CHANNEL, repo: "acme/app" }],
		}),
		events: metrics.eventLog,
		usageLedger: metrics.usageLedger,
		channelLocale,
	});
	const converse = (...posts: string[]) =>
		session.converse({
			threadId: THREAD_ID,
			threadUrl: "https://example.slack.com/archives/C1/p1",
			channel: CHANNEL,
			user: alice,
			posts,
		});
	return { session, converse, channelLocale };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("スレッドの言語", () => {
	it("英語で始まったスレッドは英語になり、後から日本語で書かれても英語のまま", async () => {
		const t = setup("ja");
		expect((await t.converse("Please add a dark mode to the app")).text).toBe(
			conversationWords("en").refused,
		);
		expect(t.session.locale()).toBe("en");

		expect((await t.converse("やっぱりダークモードは要らないです")).text).toBe(
			conversationWords("en").refused,
		);
		expect(t.session.locale()).toBe("en");
	});

	it("日本語で始まったスレッドは日本語で、後から英語で書かれても日本語のまま", async () => {
		const t = setup("en");
		expect((await t.converse("ダークモードを足してください")).text).toBe(
			conversationWords("ja").refused,
		);
		expect((await t.converse("Never mind")).text).toBe(
			conversationWords("ja").refused,
		);
		expect(t.session.locale()).toBe("ja");
	});

	it("URL だけの投稿で始まったスレッドは、チャンネルの言語になる", async () => {
		const t = setup("en");
		await t.converse("https://example.com/issues/1");
		expect(t.channelLocale).toHaveBeenCalledWith(CHANNEL);
		expect(t.session.locale()).toBe("en");
	});

	it("URL だけの投稿で始まり、チャンネルに言語が無いスレッドは日本語になる", async () => {
		const t = setup(null);
		await t.converse("https://example.com/issues/1");
		expect(t.session.locale()).toBe("ja");
	});

	it("言語が決まる前に webhook が届いたスレッドは日本語に決まり、後の英語の投稿でも変わらない", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const t = setup("en");
		expect(
			await t.session.receivePlannerResult({
				repo: "acme/app",
				issue: 1,
				run_id: "1",
				run_url: "https://github.com/acme/app/actions/runs/1",
				status: "failed",
				result: null,
				filed: null,
				truncated_references: [],
				error: "planner crashed",
			}),
		).toEqual([]);
		expect(t.session.locale()).toBe("ja");

		expect((await t.converse("Please add a dark mode")).text).toBe(
			conversationWords("ja").refused,
		);
		expect(t.channelLocale).not.toHaveBeenCalled();
	});
});
