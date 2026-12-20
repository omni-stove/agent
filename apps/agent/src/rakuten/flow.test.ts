import type { ErrandService } from "@agent/errand-contract";
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadSession } from "../agents/thread-session";
import { ConfigChannelResolver } from "../channels/resolver";
import {
	BOT_USER_ID,
	fakeSlackChat,
	isCard,
	type SlackOutbound,
} from "../chat/fake-slack.test-helper";
import { ChatIngress } from "../chat/ingress";
import type { MessagesClient } from "../conversation/conversation";
import type { SearchHotelsOutput } from "../conversation/tools/search-hotels";
import { fakeD1 } from "../d1.test-helper";
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import {
	fakeGitHubOperations,
	fakeUsers,
	threadDatabase,
} from "../questions/thread.test-helper";
import { D1SettingsStore } from "../settings/store";
import { D1UserSettingsStore } from "../settings/user-settings";
import type { Env } from "../types";
import { RAKUTEN_CREDIT } from "./travel";
import { fakeRakuten } from "./travel.test-helper";

const CHANNEL = "C0DEV";
const THREAD_TS = "1700000000.000100";
const THREAD_ID = `slack:${CHANNEL}:${THREAD_TS}`;
const ORIGIN = "https://agent.example.com";
const ALICE = "U1";
// 2026-12-01 (火) 10:00 in Japan, so that 「来週の金曜」 is 2026-12-11.
const NOW = Date.UTC(2026, 11, 1, 1, 0, 0);
const ASK = "来週の金曜から1泊、2人で新宿の近くの宿を探して";
const SEARCH = {
	checkin_date: "2026-12-11",
	checkout_date: "2026-12-12",
	adults: 2,
	place: "新宿",
};

type Scripted = Pick<Anthropic.Messages.Message, "content" | "stop_reason">;
type ModelRequest = Anthropic.Messages.MessageCreateParamsNonStreaming;

function toolUse(name: string, input: unknown): Scripted {
	return {
		content: [{ type: "tool_use", id: "toolu_1", name, input }],
		stop_reason: "tool_use",
	} as unknown as Scripted;
}

function text(value: string): Scripted {
	return {
		content: [{ type: "text", text: value, citations: null }],
		stop_reason: "end_turn",
	} as unknown as Scripted;
}

/**
 * A Messages API that answers each request with the next of `script`, given the request (so that a reply can be
 * written from the tool result it carries), and keeps every request.
 */
function scriptedMessages() {
	const script: ((request: ModelRequest) => Scripted)[] = [];
	const requests: ModelRequest[] = [];
	const client: MessagesClient = {
		async create(params) {
			requests.push(structuredClone(params));
			const next = script.shift();
			if (next === undefined) {
				throw new Error("no scripted response left");
			}
			return {
				id: `msg_${requests.length}`,
				type: "message",
				role: "assistant",
				model: params.model,
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
				...next(params),
			} as unknown as Anthropic.Messages.Message;
		},
	};
	return { client, requests, script };
}

/** The JSON `search_hotels` returned to the model, from the request that carries it. */
function hotelsResult(request: ModelRequest): SearchHotelsOutput {
	const content = request.messages.at(-1)?.content;
	const [block] = Array.isArray(content) ? content : [];
	if (block?.type !== "tool_result" || block.is_error === true) {
		throw new Error(
			`search_hotels did not return a result: ${JSON.stringify(block)}`,
		);
	}
	return JSON.parse(String(block.content)) as SearchHotelsOutput;
}

function unused(): never {
	throw new Error("not used when looking for hotels");
}

/** The thread's text posts in order. */
function texts(outbound: readonly SlackOutbound[]): string[] {
	return outbound.flatMap((entry) => {
		if (entry.kind !== "post" || entry.threadId !== THREAD_ID) {
			return [];
		}
		const { message } = entry;
		if (typeof message === "string") {
			return [message];
		}
		return isCard(message) ? [] : [message.markdown];
	});
}

/**
 * The chat ingress over one thread's real {@link ThreadSession}, whose `search_hotels` reaches Rakuten with the
 * secrets in `env` over the global `fetch`, which a fake Rakuten API stands in for.
 */
function setup(env: Partial<Env>) {
	const settings = new D1SettingsStore(fakeD1().db);
	const slack = fakeSlackChat();
	const api = scriptedMessages();
	const rakuten = fakeRakuten({});
	vi.stubGlobal("fetch", rakuten.fetch);
	const metrics = fakeMetrics();
	const errand = {
		searchSlots: unused,
		prepareBooking: unused,
		confirmBooking: unused,
		submitCode: unused,
		cancelBooking: unused,
		getBooking: unused,
	} satisfies ErrandService;
	const session = new ThreadSession({
		env: env as Env,
		run: threadDatabase(),
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		github: fakeGitHubOperations().github,
		messages: api.client,
		users: fakeUsers(),
		settings,
		userSettings: new D1UserSettingsStore(fakeD1().db),
		channels: new ConfigChannelResolver({
			channels: [{ platform: "slack", channelId: CHANNEL, repo: "acme/app" }],
		}),
		channelLocale: () => null,
		events: metrics.eventLog,
		usageLedger: metrics.usageLedger,
		errand,
		bookingScreenshots: () => ({ put: unused }),
		mailbox: { findBookingConfirmation: unused, canSearch: unused },
		calendarEvents: { addEvent: unused, deleteEvent: unused },
		freeBusy: { busyIntervals: unused },
		googleLinks: { find: async () => null },
		now: () => NOW,
	});
	const ingress = new ChatIngress({
		threads: async () => session,
		poster: () => slack.poster,
		origin: () => ORIGIN,
	});
	slack.connect(ingress);
	const mention = async (said: string) => {
		await slack.fetch(
			new Request(`${ORIGIN}/webhooks/slack`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					type: "event_callback",
					event: {
						type: "app_mention",
						user: ALICE,
						text: `<@${BOT_USER_ID}> ${said}`,
						channel: CHANNEL,
						ts: THREAD_TS,
					},
				}),
			}),
		);
		await slack.settled();
	};
	return { slack, api, rakuten, mention, settings };
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("宿の空室の依頼から候補とリンクの投稿まで", () => {
	it("このチャンネルで宿探しを止めていれば search_hotels を渡さない。ほかのチャンネルの設定は効かない", async () => {
		const t = setup({
			RAKUTEN_APPLICATION_ID: "app-id",
			RAKUTEN_ACCESS_KEY: "access-key",
		});
		await t.settings.setChannelDisabledTools(
			{ platform: "slack", channelId: "C0OTHER" },
			[],
			"alice-gh",
		);
		await t.settings.setDisabledTools("slack", ["hotels"], "alice-gh");
		t.api.script.push(() => text("止まっています"));
		await t.mention(ASK);
		await t.settings.setChannelDisabledTools(
			{ platform: "slack", channelId: CHANNEL },
			[],
			"alice-gh",
		);
		t.api.script.push(() => text("探します"));
		await t.mention(ASK);

		const offered = t.api.requests.map((request) =>
			request.tools?.map((tool) => ("name" in tool ? tool.name : null)),
		);
		expect(offered[0]).not.toContain("search_hotels");
		expect(offered[1]).toContain("search_hotels");
	});

	it("依頼 → search_hotels → 宿・プラン・合計料金・予約ページとクレジットの投稿", async () => {
		const t = setup({
			RAKUTEN_APPLICATION_ID: "app-id",
			RAKUTEN_ACCESS_KEY: "access-key",
		});
		t.api.script.push(
			() => toolUse("search_hotels", SEARCH),
			() => text("宿を探しました"),
		);
		await t.mention(ASK);

		const [first, second] = t.api.requests;
		const offered = first?.tools?.map((tool) =>
			"name" in tool ? tool.name : null,
		);
		expect(offered).toContain("search_hotels");
		const turn = first?.messages[0]?.content;
		expect(turn).toContain('"today": "2026-12-01 (火)"');
		expect(turn).toContain(ASK);

		const [search] = t.rakuten.calls("VacantHotelSearch");
		expect(Object.fromEntries(search?.searchParams ?? [])).toMatchObject({
			applicationId: "app-id",
			accessKey: "access-key",
			checkinDate: "2026-12-11",
			checkoutDate: "2026-12-12",
			adultNum: "2",
			roomNum: "1",
			largeClassCode: "japan",
			middleClassCode: "tokyo",
			smallClassCode: "tokyo",
			detailClassCode: "F",
		});
		expect(t.rakuten.headers.map((headers) => headers.get("Referer"))).toEqual(
			t.rakuten.urls.map(() => `${ORIGIN}/`),
		);

		const result = hotelsResult(second as ModelRequest);
		expect(result).toMatchObject({
			status: "found",
			area: "東京都 > 東京23区内 > 新宿・中野・荻窪・四谷",
			total_hotels: 42,
		});

		const posted = texts(t.slack.outbound);
		expect(posted).toEqual([result.status === "found" ? result.reply : ""]);
		const [reply] = posted;
		expect(reply).toContain("合計 22,000円");
		expect(reply).toContain("新宿ゲストハウス");
		expect(reply).not.toContain("宿を探しました");
		expect(reply?.split("\n").at(-1)).toBe(RAKUTEN_CREDIT);
	});

	it("楽天のアプリ ID かアクセスキーが無ければ楽天を呼ばず、設定を頼むよう返す", async () => {
		const t = setup({ RAKUTEN_APPLICATION_ID: "app-id" });
		t.api.script.push(
			() => toolUse("search_hotels", SEARCH),
			(request) => {
				const content = request.messages.at(-1)?.content;
				const [block] = Array.isArray(content) ? content : [];
				return text(
					block?.type === "tool_result" ? String(block.content) : "（無し）",
				);
			},
		);
		await t.mention(ASK);

		expect(t.rakuten.urls).toEqual([]);
		expect(texts(t.slack.outbound)).toEqual([
			"楽天の設定がないため、宿を探せません。管理者に楽天ウェブサービスのアプリ ID とアクセスキーの設定を頼んでください",
		]);
	});
});
