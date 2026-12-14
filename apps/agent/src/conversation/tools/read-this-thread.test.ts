import { describe, expect, it } from "vitest";
import { DiscordThreadHistory } from "../../chat-history/discord";
import { SlackThreadHistory } from "../../chat-history/slack";
import { TeamsThreadHistory } from "../../chat-history/teams";
import { ChatHistoryError } from "../../chat-history/types";
import type { MeetingCopilotNotes } from "../../microsoft/copilot-notes";
import type { ChatUser, ToolContext } from "../../types";
import { toolErrorMessage } from "../errors";
import { readThisThreadTool } from "./read-this-thread";

const slackUser: ChatUser = { platform: "slack", userId: "U0ALICE" };
const discordUser: ChatUser = { platform: "discord", userId: "100" };

const context = (threadId: string, user: ChatUser) =>
	({ threadId, user, locale: "ja" }) as unknown as ToolContext;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

/** A fake Slack API whose thread holds `count` posts by alice, oldest first, in one page. */
function fakeSlack(count: number, text = (index: number) => `post ${index}`) {
	return (async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		if (url.pathname === "/api/users.info") {
			return json({ ok: true, user: { profile: { display_name: "Alice" } } });
		}
		if (url.pathname === "/api/conversations.replies") {
			return json({
				ok: true,
				messages: Array.from({ length: count }, (_, index) => ({
					ts: `${1795000000 + index * 60}.000100`,
					user: "U0ALICE",
					text: text(index),
				})),
			});
		}
		throw new Error(`unexpected ${url}`);
	}) as typeof fetch;
}

/** A fake Discord API whose thread `500` holds `count` posts by Bob, listed newest first as Discord does. */
function fakeDiscord(count: number) {
	return (async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		if (url.pathname !== "/api/v10/channels/500/messages") {
			throw new Error(`unexpected ${url}`);
		}
		const after = BigInt(url.searchParams.get("after") ?? "0");
		const limit = Number(url.searchParams.get("limit"));
		const page = Array.from({ length: count }, (_, index) => ({
			id: String(1000 + index),
			type: 0,
			content: `post ${index}`,
			timestamp: new Date(Date.UTC(2026, 10, 20, 3, index)).toISOString(),
			author: { id: "200", username: "bob", global_name: "Bob" },
		}))
			.filter((message) => BigInt(message.id) > after)
			.slice(0, limit)
			.reverse();
		return json(page);
	}) as typeof fetch;
}

describe("read_this_thread", () => {
	it("Slack のスレッドの投稿を古い順に、投稿者の名前と JST の時刻で返す", async () => {
		const tool = readThisThreadTool({
			reader: new SlackThreadHistory({
				botToken: "xoxb",
				fetch: fakeSlack(2),
				locale: () => "ja",
			}),
		});

		const output = await tool.run(
			{},
			context("slack:C0DEV:1795000000.000100", slackUser),
		);

		expect(output).toEqual({
			messages: [
				{
					author: "Alice",
					text: "post 0",
					posted_at: jstMinuteOf(1795000000),
				},
				{
					author: "Alice",
					text: "post 1",
					posted_at: jstMinuteOf(1795000060),
				},
			],
			truncated: false,
		});
	});

	it("100件を超える Slack のスレッドは古い100件にして truncated を立てる", async () => {
		const tool = readThisThreadTool({
			reader: new SlackThreadHistory({
				botToken: "xoxb",
				fetch: fakeSlack(150),
				locale: () => "ja",
			}),
		});

		const output = await tool.run(
			{},
			context("slack:C0DEV:1795000000.000100", slackUser),
		);

		expect(output.messages).toHaveLength(100);
		expect(output.messages[0].text).toBe("post 0");
		expect(output.messages[99].text).toBe("post 99");
		expect(output.truncated).toBe(true);
	});

	it("長すぎる投稿は 3000 文字で切って truncated を立てる", async () => {
		const tool = readThisThreadTool({
			reader: new SlackThreadHistory({
				botToken: "xoxb",
				fetch: fakeSlack(2, (index) =>
					index === 0 ? "あ".repeat(3001) : "短い",
				),
				locale: () => "ja",
			}),
		});

		const output = await tool.run(
			{},
			context("slack:C0DEV:1795000000.000100", slackUser),
		);

		expect(output.messages[0].text).toBe(`${"あ".repeat(3000)}…`);
		expect(output.messages[1].text).toBe("短い");
		expect(output.truncated).toBe(true);
	});

	it("Discord のスレッドの投稿を古い順に返し、100件を超えると切って truncated を立てる", async () => {
		const short = readThisThreadTool({
			reader: new DiscordThreadHistory({
				botToken: "bot",
				fetch: fakeDiscord(3),
				locale: () => "ja",
			}),
		});
		const long = readThisThreadTool({
			reader: new DiscordThreadHistory({
				botToken: "bot",
				fetch: fakeDiscord(250),
				locale: () => "ja",
			}),
		});
		const threadId = "discord:900:300:500";

		const first = await short.run({}, context(threadId, discordUser));
		expect(first).toEqual({
			messages: [
				{ author: "Bob", text: "post 0", posted_at: "2026-11-20 12:00" },
				{ author: "Bob", text: "post 1", posted_at: "2026-11-20 12:01" },
				{ author: "Bob", text: "post 2", posted_at: "2026-11-20 12:02" },
			],
			truncated: false,
		});
		const output = await long.run({}, context(threadId, discordUser));
		expect(output.messages.map((message) => message.text)).toEqual(
			Array.from({ length: 100 }, (_, index) => `post ${index}`),
		);
		expect(output.truncated).toBe(true);
	});

	describe("Teams の会議チャット", () => {
		const teamsUser: ChatUser = { platform: "teams", userId: "29:alice" };
		const part = (value: string) =>
			Buffer.from(value, "utf8").toString("base64url");
		const teamsThread = (conversationId: string) =>
			`teams:${part(conversationId)}:${part("https://smba.trafficmanager.net/jp/")}`;
		const meetingThread = teamsThread("19:meeting_NjA0ZDQ3@thread.v2");
		const config = {
			appId: "app-id",
			appPassword: "secret",
			tenantId: "11111111-2222-3333-4444-555555555555",
		};

		/**
		 * A Teams reader over a fake meeting whose newest transcript has `entries` from 10:00 JST, with
		 * `copilotNotes` as Copilot's notes.
		 */
		const meetingReader = (
			entries: [string, string][],
			copilotNotes: MeetingCopilotNotes[] = [],
		) =>
			new TeamsThreadHistory({
				transcripts: {
					async readMeeting() {
						return {
							copilotNotes,
							transcripts: [
								{
									id: "t1",
									createdAt: "2026-12-10T01:00:00Z",
									speakersShown: true,
									entries: entries.map(([speaker, text], index) => ({
										speaker,
										text,
										offsetMs: index * 60_000,
										startedAt: new Date(
											Date.parse("2026-12-10T01:00:00Z") + index * 60_000,
										).toISOString(),
									})),
								},
							],
						};
					},
				},
			});

		it("会議の文字起こしを話者ごとに返す", async () => {
			const tool = readThisThreadTool({
				reader: meetingReader([
					["Alice", "見積もりは金曜に出すことにします"],
					["Bob", "では私が作ります"],
				]),
			});

			const output = await tool.run({}, context(meetingThread, teamsUser));

			expect(output).toEqual({
				messages: [
					{
						author: "Alice",
						text: "見積もりは金曜に出すことにします",
						posted_at: "2026-12-10 10:00",
					},
					{
						author: "Bob",
						text: "では私が作ります",
						posted_at: "2026-12-10 10:01",
					},
				],
				truncated: false,
			});
		});

		it("Copilot のメモと TODO があれば meeting_summary として文字起こしに添える", async () => {
			const tool = readThisThreadTool({
				reader: meetingReader(
					[["Alice", "見積もりは金曜に出すことにします"]],
					[
						{
							id: "i1",
							createdAt: "2026-12-10T01:00:00Z",
							notes: [
								{
									title: "見積もり",
									text: "金曜に出すことにした",
									subpoints: [{ title: "担当", text: "Bob が作る" }],
								},
							],
							actionItems: [
								{ title: "見積もりを出す", text: "金曜まで", owner: "Bob" },
							],
						},
					],
				),
			});

			const output = await tool.run({}, context(meetingThread, teamsUser));

			expect(output.messages).toHaveLength(1);
			expect(output.meeting_summary).toEqual({
				notes: [
					{
						title: "見積もり",
						text: "金曜に出すことにした",
						subpoints: [{ title: "担当", text: "Bob が作る" }],
					},
				],
				action_items: [
					{ title: "見積もりを出す", text: "金曜まで", owner: "Bob" },
				],
			});
		});

		it("1時間ほどの会議の文字起こしは、100件・1件 3000 文字を超えても切らない", async () => {
			const entries: [string, string][] = Array.from(
				{ length: 400 },
				(_, index) => [index % 2 === 0 ? "Alice" : "Bob", "あ".repeat(100)],
			);
			entries[0] = ["Alice", "い".repeat(4000)];
			const tool = readThisThreadTool({ reader: meetingReader(entries) });

			const output = await tool.run({}, context(meetingThread, teamsUser));

			expect(output.messages).toHaveLength(400);
			expect(output.messages[0].text).toBe("い".repeat(4000));
			expect(output.truncated).toBe(false);
		});

		it("文字起こしは全体で 60000 文字までにして、超えたところで切って truncated を立てる", async () => {
			const entries: [string, string][] = Array.from(
				{ length: 70 },
				(_, index) => [index % 2 === 0 ? "Alice" : "Bob", "あ".repeat(1000)],
			);
			entries[59] = ["Bob", "う".repeat(1500)];
			const tool = readThisThreadTool({ reader: meetingReader(entries) });

			const output = await tool.run({}, context(meetingThread, teamsUser));

			expect(output.messages).toHaveLength(60);
			expect(output.messages[59].text).toBe(`${"う".repeat(1000)}…`);
			expect(
				output.messages.reduce(
					(sum, message) => sum + [...message.text.replace(/…$/, "")].length,
					0,
				),
			).toBe(60_000);
			expect(output.truncated).toBe(true);
		});

		it("会議チャットでない Teams のスレッドでは、読めない理由をそのままモデルに返す", async () => {
			const tool = readThisThreadTool({
				reader: new TeamsThreadHistory({
					config,
					fetch: (async () => {
						throw new Error("Graph must not be called");
					}) as typeof fetch,
					locale: () => "ja",
				}),
			});

			const error = await tool
				.run(
					{},
					context(teamsThread("19:abc@thread.tacv2;messageid=1"), teamsUser),
				)
				.catch((thrown: unknown) => thrown);

			expect(error).toBeInstanceOf(ChatHistoryError);
			expect(toolErrorMessage(error, "ja")).toMatchObject({
				message:
					"このスレッドは Teams の会議チャットではないため、会議の文字起こしを読めません",
				expected: true,
			});
		});
	});

	it("読めないスレッドでは、理由をそのままモデルに返す", async () => {
		const tool = readThisThreadTool({
			reader: new SlackThreadHistory({
				botToken: "xoxb",
				fetch: fakeSlack(0),
				locale: () => "ja",
			}),
		});

		const error = await tool
			.run({}, context("slack:D0DM:", slackUser))
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(ChatHistoryError);
		expect(toolErrorMessage(error, "ja")).toEqual({
			message: "このスレッドの投稿はプラットフォームから読めません",
			expected: true,
			final: true,
		});
	});
});

function jstMinuteOf(seconds: number): string {
	return new Date(seconds * 1000 + 9 * 60 * 60 * 1000)
		.toISOString()
		.slice(0, 16)
		.replace("T", " ");
}
