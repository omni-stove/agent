import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocaleSource } from "../i18n/locale";
import type { MeetingTranscript } from "../microsoft/meeting-transcripts";
import { DiscordThreadHistory } from "./discord";
import { threadHistoryFor } from "./readers";
import { SlackThreadHistory } from "./slack";
import { TeamsThreadHistory } from "./teams";
import { ChatHistoryError } from "./types";

const ja: LocaleSource = () => "ja";
const en: LocaleSource = () => "en";

/** A fake `fetch` that answers each URL with the first route whose prefix it starts with, and records the URLs. */
function fakeFetch(routes: Record<string, (url: URL) => Response>) {
	const calls: string[] = [];
	const fetcher = (async (input: RequestInfo | URL) => {
		const url = String(input);
		calls.push(url);
		const route = Object.keys(routes).find((prefix) => url.startsWith(prefix));
		if (route === undefined) {
			throw new Error(`unexpected ${url}`);
		}
		return routes[route](new URL(url));
	}) as typeof fetch;
	return { fetcher, calls };
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("SlackThreadHistory", () => {
	const replies = "https://slack.com/api/conversations.replies";
	const usersInfo = "https://slack.com/api/users.info";
	const threadId = "slack:C0DEV:1795000000.000100";
	const users: Record<string, unknown> = {
		U0ALICE: { name: "alice", profile: { display_name: "Alice" } },
		U0BOB: { name: "bob", real_name: "Bob Smith", profile: {} },
	};

	function userRoute(url: URL) {
		const user = users[url.searchParams.get("user") ?? ""];
		return json(
			user === undefined
				? { ok: false, error: "user_not_found" }
				: { ok: true, user },
		);
	}

	it("スレッドの投稿を古い順に、投稿者の表示名と時刻をつけて返す", async () => {
		const { fetcher, calls } = fakeFetch({
			[replies]: () =>
				json({
					ok: true,
					has_more: false,
					messages: [
						{ ts: "1795000000.000100", user: "U0ALICE", text: "議題は3つ" },
						{ ts: "1795000060.000200", user: "U0BOB", text: "1つめは済み" },
						{
							ts: "1795000120.000300",
							bot_id: "B0AGENT",
							bot_profile: { name: "agent" },
							text: "了解しました",
						},
						{ ts: "1795000180.000400", user: "U0GONE", text: "退職者" },
						{ ts: "1795000240.000500", user: "U0ALICE", text: "以上" },
					],
				}),
			[usersInfo]: userRoute,
		});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const reader = new SlackThreadHistory({
			botToken: "xoxb",
			fetch: fetcher,
			locale: ja,
		});

		const history = await reader.readThread(threadId, 100);

		expect(history).toEqual({
			posts: [
				{
					authorId: "U0ALICE",
					authorName: "Alice",
					text: "議題は3つ",
					postedAt: new Date(1795000000000.1).toISOString(),
				},
				{
					authorId: "U0BOB",
					authorName: "Bob Smith",
					text: "1つめは済み",
					postedAt: new Date(1795000060000.2).toISOString(),
				},
				{
					authorId: "B0AGENT",
					authorName: "agent",
					text: "了解しました",
					postedAt: new Date(1795000120000.3).toISOString(),
				},
				{
					authorId: "U0GONE",
					authorName: null,
					text: "退職者",
					postedAt: new Date(1795000180000.4).toISOString(),
				},
				{
					authorId: "U0ALICE",
					authorName: "Alice",
					text: "以上",
					postedAt: new Date(1795000240000.5).toISOString(),
				},
			],
			truncated: false,
		});
		const replyCall = new URL(calls[0]);
		expect(Object.fromEntries(replyCall.searchParams)).toEqual({
			channel: "C0DEV",
			ts: "1795000000.000100",
			limit: "101",
		});
		expect(calls.filter((url) => url.startsWith(usersInfo))).toHaveLength(3);
	});

	it("上限を超えるスレッドは古い方から上限まで返し、truncated を立てる", async () => {
		const page = (from: number, count: number) =>
			Array.from({ length: count }, (_, index) => ({
				ts: `${1795000000 + from + index}.000000`,
				user: "U0ALICE",
				text: `post ${from + index}`,
			}));
		const { fetcher, calls } = fakeFetch({
			[replies]: (url) =>
				url.searchParams.get("cursor") === null
					? json({
							ok: true,
							has_more: true,
							messages: page(0, 2),
							response_metadata: { next_cursor: "next" },
						})
					: json({
							ok: true,
							has_more: true,
							messages: page(2, 2),
							response_metadata: { next_cursor: "more" },
						}),
			[usersInfo]: userRoute,
		});
		const reader = new SlackThreadHistory({
			botToken: "xoxb",
			fetch: fetcher,
			locale: ja,
		});

		const history = await reader.readThread(threadId, 3);

		expect(history.posts.map((post) => post.text)).toEqual([
			"post 0",
			"post 1",
			"post 2",
		]);
		expect(history.truncated).toBe(true);
		expect(calls.filter((url) => url.startsWith(replies))).toHaveLength(2);
	});

	it("スレッドでない ID は Slack を呼ばずに断る", async () => {
		const { fetcher, calls } = fakeFetch({});
		const reader = new SlackThreadHistory({
			botToken: "xoxb",
			fetch: fetcher,
			locale: ja,
		});
		for (const threadId of ["slack:D0DM:", "discord:1:2:3"]) {
			await expect(reader.readThread(threadId, 100)).rejects.toThrow(
				ChatHistoryError,
			);
		}
		expect(calls).toEqual([]);
	});

	it("Slack の断りを、スレッドの言語の理由にして投げる", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { fetcher } = fakeFetch({
			[replies]: () => json({ ok: false, error: "not_in_channel" }),
		});
		const { fetcher: failing } = fakeFetch({
			[replies]: () => json({ ok: false, error: "toString" }),
		});

		await expect(
			new SlackThreadHistory({
				botToken: "xoxb",
				fetch: fetcher,
				locale: en,
			}).readThread(threadId, 100),
		).rejects.toThrow(
			new ChatHistoryError(
				"The Slack app isn't in this channel, so it can't read the thread",
			),
		);
		await expect(
			new SlackThreadHistory({
				botToken: "xoxb",
				fetch: failing,
				locale: ja,
			}).readThread(threadId, 100),
		).rejects.toThrow(
			new ChatHistoryError("Slack からスレッドを読めませんでした（toString）"),
		);
	});
});

describe("DiscordThreadHistory", () => {
	const api = "https://discord.com/api/v10";
	const threadId = "discord:900:300:500";
	const message = (id: string, content: string, type = 0) => ({
		id,
		type,
		content,
		timestamp: `2026-11-20T03:00:${id.slice(-2)}.000000+00:00`,
		author: { id: "200", username: "bob", global_name: "Bob" },
	});

	it("スレッドの投稿を古い順に返し、始まりの投稿は親チャンネルから読む", async () => {
		const { fetcher, calls } = fakeFetch({
			[`${api}/channels/500/messages?`]: () =>
				json([
					message("520", "了解"),
					{ ...message("515", ""), type: 7 },
					message("510", "どうする？", 19),
					message("505", "", 21),
				]),
			[`${api}/channels/300/messages/500`]: () =>
				json({
					...message("500", "リリースの相談です"),
					author: { id: "100", username: "alice", global_name: null },
				}),
		});
		const reader = new DiscordThreadHistory({
			botToken: "bot",
			fetch: fetcher,
			locale: ja,
		});

		const history = await reader.readThread(threadId, 100);

		expect(history).toEqual({
			posts: [
				{
					authorId: "100",
					authorName: "alice",
					text: "リリースの相談です",
					postedAt: "2026-11-20T03:00:00.000000+00:00",
				},
				{
					authorId: "200",
					authorName: "Bob",
					text: "どうする？",
					postedAt: "2026-11-20T03:00:10.000000+00:00",
				},
				{
					authorId: "200",
					authorName: "Bob",
					text: "了解",
					postedAt: "2026-11-20T03:00:20.000000+00:00",
				},
			],
			truncated: false,
		});
		const list = new URL(calls[0]);
		expect(Object.fromEntries(list.searchParams)).toEqual({
			after: "0",
			limit: "100",
		});
	});

	it("上限を超えるスレッドは古い方から上限まで返し、truncated を立てる", async () => {
		const ids = (from: number, count: number) =>
			Array.from({ length: count }, (_, index) =>
				message(String(1000 + from + index), `post ${from + index}`),
			).reverse();
		const { fetcher, calls } = fakeFetch({
			[`${api}/channels/500/messages?`]: (url) =>
				json(
					url.searchParams.get("after") === "0" ? ids(0, 100) : ids(100, 50),
				),
		});
		const reader = new DiscordThreadHistory({
			botToken: "bot",
			fetch: fetcher,
			locale: ja,
		});

		const history = await reader.readThread(threadId, 120);

		expect(history.posts).toHaveLength(120);
		expect(history.posts[0].text).toBe("post 0");
		expect(history.posts[119].text).toBe("post 119");
		expect(history.truncated).toBe(true);
		expect(new URL(calls[1]).searchParams.get("after")).toBe("1099");
	});

	it("消えた始まりの投稿は飛ばして残りを返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { fetcher } = fakeFetch({
			[`${api}/channels/500/messages?`]: () =>
				json([message("510", "残った返信"), message("505", "", 21)]),
			[`${api}/channels/300/messages/500`]: () =>
				json({ message: "Unknown Message" }, 404),
		});
		const reader = new DiscordThreadHistory({
			botToken: "bot",
			fetch: fetcher,
			locale: ja,
		});

		const history = await reader.readThread(threadId, 100);

		expect(history.posts.map((post) => post.text)).toEqual(["残った返信"]);
	});

	it("スレッドでない ID は Discord を呼ばずに断り、権限が無ければ理由を伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { fetcher, calls } = fakeFetch({
			[`${api}/channels/500/messages?`]: () => json({}, 403),
		});
		const reader = new DiscordThreadHistory({
			botToken: "bot",
			fetch: fetcher,
			locale: en,
		});

		await expect(reader.readThread("discord:900:300", 100)).rejects.toThrow(
			new ChatHistoryError(
				"This thread's posts can't be read from the platform",
			),
		);
		expect(calls).toEqual([]);
		await expect(reader.readThread(threadId, 100)).rejects.toThrow(
			new ChatHistoryError(
				"The bot has no permission to read this thread. Ask an administrator to check the bot's View Channel and Read Message History permissions",
			),
		);
	});
});

describe("TeamsThreadHistory", () => {
	const teamsThreadId = (conversationId: string) => {
		const part = (value: string) =>
			Buffer.from(value, "utf8").toString("base64url");
		return `teams:${part(conversationId)}:${part("https://smba.trafficmanager.net/jp/")}`;
	};
	const meetingThread = teamsThreadId("19:meeting_NjA0ZDQ3@thread.v2");
	const transcript = (
		id: string,
		createdAt: string,
		lines: [string | null, string][],
	): MeetingTranscript => ({
		id,
		createdAt,
		speakersShown: lines.every(([speaker]) => speaker !== null),
		entries: lines.map(([speaker, text], index) => ({
			speaker,
			text,
			offsetMs: index * 1000,
			startedAt: new Date(Date.parse(createdAt) + index * 1000).toISOString(),
		})),
	});

	it("会議チャットでは、同じ会議の文字起こしを古い順に話者ごとの投稿にして返す", async () => {
		const asked: { threadId: string; maxTranscripts?: number }[] = [];
		const reader = new TeamsThreadHistory({
			transcripts: {
				async readMeeting(threadId, options) {
					asked.push({ threadId, maxTranscripts: options?.maxTranscripts });
					return {
						transcripts: [
							transcript("t3", "2026-12-10T02:30:00Z", [
								["Bob", "金曜までに見積もりを出します"],
							]),
							transcript("t2", "2026-12-10T01:00:00Z", [
								["Alice", "今日は見積もりの件です"],
								["Bob", "了解です"],
							]),
							transcript("t1", "2026-12-03T01:00:00Z", [["Alice", "先週の回"]]),
						],
						copilotNotes: [],
					};
				},
			},
		});

		const history = await reader.readThread(meetingThread, 100);

		expect(asked).toEqual([{ threadId: meetingThread, maxTranscripts: 3 }]);
		expect(history).toEqual({
			posts: [
				{
					authorId: null,
					authorName: "Alice",
					text: "今日は見積もりの件です",
					postedAt: "2026-12-10T01:00:00.000Z",
				},
				{
					authorId: null,
					authorName: "Bob",
					text: "了解です",
					postedAt: "2026-12-10T01:00:01.000Z",
				},
				{
					authorId: null,
					authorName: "Bob",
					text: "金曜までに見積もりを出します",
					postedAt: "2026-12-10T02:30:00.000Z",
				},
			],
			truncated: false,
			transcript: true,
		});
	});

	it("maxPosts では文字起こしを切らない", async () => {
		const lines: [string, string][] = Array.from({ length: 150 }, (_, i) => [
			i % 2 === 0 ? "Alice" : "Bob",
			`発言 ${i}`,
		]);
		const reader = new TeamsThreadHistory({
			transcripts: {
				async readMeeting() {
					return {
						transcripts: [transcript("t1", "2026-12-10T01:00:00Z", lines)],
						copilotNotes: [],
					};
				},
			},
		});

		const history = await reader.readThread(meetingThread, 100);

		expect(history.posts).toHaveLength(150);
		expect(history.truncated).toBe(false);
	});

	it("Copilot が書いたメモと TODO があれば、古い順につないで meetingSummary に入れる", async () => {
		const reader = new TeamsThreadHistory({
			transcripts: {
				async readMeeting() {
					return {
						transcripts: [
							transcript("t1", "2026-12-10T01:00:00Z", [["Alice", "始めます"]]),
						],
						copilotNotes: [
							{
								id: "i1",
								createdAt: "2026-12-10T01:00:00Z",
								notes: [
									{ title: "見積もり", text: "金曜に出す", subpoints: [] },
								],
								actionItems: [
									{ title: "見積もり", text: "金曜までに出す", owner: "Bob" },
								],
							},
							{
								id: "i2",
								createdAt: "2026-12-10T02:00:00Z",
								notes: [{ title: "日程", text: "次回は来週", subpoints: [] }],
								actionItems: [],
							},
						],
					};
				},
			},
		});

		const history = await reader.readThread(meetingThread, 100);

		expect(history.meetingSummary).toEqual({
			notes: [
				{ title: "見積もり", text: "金曜に出す", subpoints: [] },
				{ title: "日程", text: "次回は来週", subpoints: [] },
			],
			actionItems: [
				{ title: "見積もり", text: "金曜までに出す", owner: "Bob" },
			],
		});
	});

	it("Copilot のメモがなければ meetingSummary を付けない", async () => {
		const reader = new TeamsThreadHistory({
			transcripts: {
				async readMeeting() {
					return {
						transcripts: [
							transcript("t1", "2026-12-10T01:00:00Z", [["Alice", "始めます"]]),
						],
						copilotNotes: [],
					};
				},
			},
		});

		const history = await reader.readThread(meetingThread, 100);

		expect(history).not.toHaveProperty("meetingSummary");
	});

	it("会議チャットでない Teams のスレッドでは、Graph を呼ばずに読めない理由を返す", async () => {
		const { fetcher, calls } = fakeFetch({});
		const reader = new TeamsThreadHistory({
			config: {
				appId: "app-id",
				appPassword: "secret",
				tenantId: "11111111-2222-3333-4444-555555555555",
			},
			fetch: fetcher,
			locale: ja,
		});

		const error = await reader
			.readThread(teamsThreadId("19:abc@thread.tacv2;messageid=1"), 100)
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(ChatHistoryError);
		expect(error).toMatchObject({
			kind: "notMeetingChat",
			message:
				"このスレッドは Teams の会議チャットではないため、会議の文字起こしを読めません",
		});
		expect(calls).toEqual([]);
	});
});

describe("threadHistoryFor", () => {
	it("Teams の Entra アプリがそろっていれば Teams の reader を作る", () => {
		const readers = threadHistoryFor(
			{
				TEAMS_APP_ID: "app-id",
				TEAMS_APP_PASSWORD: "secret",
				TEAMS_APP_TENANT_ID: "tenant",
			},
			ja,
		);
		expect(Object.keys(readers)).toEqual(["teams"]);
		expect(readers.teams).toBeInstanceOf(TeamsThreadHistory);
		expect(
			Object.keys(
				threadHistoryFor(
					{ TEAMS_APP_ID: "app-id", TEAMS_APP_PASSWORD: "x" },
					ja,
				),
			),
		).toEqual([]);
	});

	it("トークンのあるプラットフォームの reader だけを作る", () => {
		expect(
			Object.keys(threadHistoryFor({ SLACK_BOT_TOKEN: "xoxb" }, ja)),
		).toEqual(["slack"]);
		expect(
			Object.keys(
				threadHistoryFor(
					{ SLACK_BOT_TOKEN: " ", DISCORD_BOT_TOKEN: "bot" },
					ja,
				),
			),
		).toEqual(["discord"]);
	});
});
