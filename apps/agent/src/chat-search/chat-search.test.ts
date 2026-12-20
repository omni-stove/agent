import { describe, expect, it, vi } from "vitest";
import type { LocaleSource } from "../i18n/locale";
import type { ChatUser } from "../types";
import { DiscordMessageSearch } from "./discord";
import { chatSearchFor } from "./searchers";
import { SlackMessageSearch } from "./slack";
import { ChatSearchError, type ChatSearchQuery } from "./types";

const ja: LocaleSource = () => "ja";
const en: LocaleSource = () => "en";
const slackUser: ChatUser = { platform: "slack", userId: "U0ALICE" };
const discordUser: ChatUser = { platform: "discord", userId: "100" };
const query: ChatSearchQuery = {
	timeZone: "Asia/Tokyo",
	text: "リリース",
	after: null,
	before: null,
	sort: "relevance",
};

/** A fake `fetch` that answers each URL with the first route whose prefix it starts with, and records calls. */
function fakeFetch(routes: Record<string, () => Response>) {
	const calls: { url: string; init: RequestInit | undefined }[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, init });
		const route = Object.keys(routes).find((prefix) => url.startsWith(prefix));
		if (route === undefined) {
			throw new Error(`unexpected ${url}`);
		}
		return routes[route]();
	}) as typeof fetch;
	return { fetcher, calls };
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

describe("SlackMessageSearch", () => {
	const url = "https://slack.com/api/assistant.search.context";

	it("action_token と公開チャンネルだけの指定で検索し、投稿を返す", async () => {
		const { fetcher, calls } = fakeFetch({
			[url]: () =>
				json({
					ok: true,
					results: {
						messages: [
							{
								author_user_id: "U0BOB",
								author_name: "bob",
								channel_id: "C0DEV",
								channel_name: "dev",
								message_ts: "1795000000.000100",
								content: "リリースは金曜",
								permalink:
									"https://acme.slack.com/archives/C0DEV/p1795000000000100",
							},
						],
					},
				}),
		});
		const search = new SlackMessageSearch({
			botToken: "xoxb",
			fetch: fetcher,
			locale: ja,
		});

		const hits = await search.search(
			{ ...query, after: "2026-11-01", before: "2026-11-30", sort: "newest" },
			slackUser,
			"action-1",
		);

		const body = calls[0].init?.body as URLSearchParams;
		expect(Object.fromEntries(body)).toEqual({
			query: "リリース",
			action_token: "action-1",
			channel_types: "public_channel",
			content_types: "messages",
			limit: "20",
			sort: "timestamp",
			sort_dir: "desc",
			// 2026-11-01T00:00+09:00 less a second, and 2026-12-01T00:00+09:00.
			after: "1793458799",
			before: "1796050800",
		});
		expect(hits).toEqual([
			{
				channel: { id: "C0DEV", name: "dev" },
				author: { id: "U0BOB", name: "bob" },
				text: "リリースは金曜",
				postedAt: new Date(1795000000000.1).toISOString(),
				url: "https://acme.slack.com/archives/C0DEV/p1795000000000100",
			},
		]);
	});

	it("action_token が無ければ Slack を呼ばずに断る", async () => {
		const { fetcher, calls } = fakeFetch({});
		const search = new SlackMessageSearch({
			botToken: "xoxb",
			fetch: fetcher,
			locale: ja,
		});
		await expect(search.search(query, slackUser, null)).rejects.toThrow(
			ChatSearchError,
		);
		expect(calls).toEqual([]);
	});

	it("スコープが無いと、足すべきスコープを示して断る", async () => {
		const { fetcher } = fakeFetch({
			[url]: () => json({ ok: false, error: "missing_scope" }),
		});
		const search = new SlackMessageSearch({
			botToken: "xoxb",
			fetch: fetcher,
			locale: ja,
		});
		await expect(search.search(query, slackUser, "a")).rejects.toThrow(
			"search:read.public",
		);
	});

	it("Slack 以外のユーザーは断る", async () => {
		const { fetcher } = fakeFetch({});
		const search = new SlackMessageSearch({
			botToken: "xoxb",
			fetch: fetcher,
			locale: ja,
		});
		await expect(search.search(query, discordUser, "a")).rejects.toThrow(
			ChatSearchError,
		);
	});

	it("英語のスレッドでは理由を英語で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { fetcher } = fakeFetch({
			[url]: () => json({ ok: false, error: "missing_scope" }),
		});
		const { fetcher: failingFetch } = fakeFetch({
			[url]: () => json({ ok: false, error: "toString" }),
		});
		const search = new SlackMessageSearch({
			botToken: "xoxb",
			fetch: fetcher,
			locale: en,
		});
		const failing = new SlackMessageSearch({
			botToken: "xoxb",
			fetch: failingFetch,
			locale: en,
		});

		await expect(search.search(query, slackUser, null)).rejects.toThrow(
			new ChatSearchError(
				"Slack can only be searched for someone who has posted in this thread with @agent. Mention @agent and ask again",
			),
		);
		await expect(search.search(query, slackUser, "a")).rejects.toThrow(
			new ChatSearchError(
				"The Slack app has no permission to search. Ask an administrator to add the bot scope search:read.public",
			),
		);
		await expect(failing.search(query, slackUser, "a")).rejects.toThrow(
			new ChatSearchError("Couldn't search Slack (toString)"),
		);
	});
});

describe("chatSearchFor", () => {
	it("トークンのあるプラットフォームの検索をスレッドの言語で作る", async () => {
		const searchers = chatSearchFor(
			{
				SLACK_BOT_TOKEN: "xoxb",
				DISCORD_BOT_TOKEN: "bot",
				DISCORD_GUILD_ID: "900",
			},
			en,
		);

		await expect(
			searchers.discord?.search(query, slackUser, null),
		).rejects.toThrow(
			new ChatSearchError(
				"Discord can only be searched when a Discord user asks",
			),
		);
		await expect(
			searchers.slack?.search(query, discordUser, "a"),
		).rejects.toThrow(
			new ChatSearchError("Slack can only be searched when a Slack user asks"),
		);
	});
});

describe("DiscordMessageSearch", () => {
	const api = "https://discord.com/api/v10/guilds/900";
	const VIEW = 1 << 10;
	const HISTORY = 1 << 16;
	const message = (id: string, channel: string) => [
		{
			id,
			channel_id: channel,
			content: `post ${id}`,
			timestamp: "2026-11-20T03:00:00.000000+00:00",
			hit: true,
			author: { id: "200", username: "bob", global_name: "Bob" },
		},
	];

	function routes(search: () => Response) {
		return fakeFetch({
			[`${api}/channels`]: () =>
				json([
					{ id: "1", name: "general", permission_overwrites: [] },
					{
						id: "2",
						name: "staff",
						permission_overwrites: [
							{ id: "900", type: 0, allow: "0", deny: String(VIEW) },
						],
					},
					{
						id: "3",
						name: "announcements",
						permission_overwrites: [
							{ id: "900", type: 0, allow: String(HISTORY), deny: "0" },
						],
					},
				]),
			[`${api}/roles`]: () =>
				json([
					{ id: "900", permissions: String(VIEW) },
					{ id: "901", permissions: String(VIEW | HISTORY) },
				]),
			[`${api}/messages/search`]: search,
		});
	}

	it("@everyone が読めるチャンネルとその公開スレッドの投稿だけを返す", async () => {
		const { fetcher, calls } = routes(() =>
			json({
				total_results: 5,
				messages: [
					message("11", "1"),
					message("12", "2"),
					message("13", "3"),
					message("14", "50"),
					message("15", "51"),
				],
				threads: [
					{ id: "50", name: "public-thread", type: 11, parent_id: "3" },
					{ id: "51", name: "private-thread", type: 12, parent_id: "3" },
				],
			}),
		);
		const search = new DiscordMessageSearch({
			botToken: "bot",
			guildId: "900",
			fetch: fetcher,
			locale: ja,
		});

		const hits = await search.search(query, discordUser);

		// @everyone has View Channel but not Read Message History, except where #announcements allows it.
		expect(hits.map((hit) => [hit.channel.name, hit.text])).toEqual([
			["announcements", "post 13"],
			["public-thread", "post 14"],
		]);
		expect(hits[0]).toMatchObject({
			author: { id: "200", name: "Bob" },
			url: "https://discord.com/channels/900/3/13",
		});
		const searchUrl = new URL(
			calls.find((call) => call.url.includes("/messages/search"))?.url ?? "",
		);
		expect(Object.fromEntries(searchUrl.searchParams)).toEqual({
			content: "リリース",
			limit: "25",
			sort_by: "relevance",
			sort_order: "desc",
		});
	});

	it("期間を snowflake の min_id と max_id にする", async () => {
		const { fetcher, calls } = routes(() => json({ messages: [] }));
		const search = new DiscordMessageSearch({
			botToken: "bot",
			guildId: "900",
			fetch: fetcher,
			locale: ja,
		});
		await search.search(
			{ ...query, after: "2026-11-01", before: "2026-11-01" },
			discordUser,
		);
		const searchUrl = new URL(
			calls.find((call) => call.url.includes("/messages/search"))?.url ?? "",
		);
		const from = Date.parse("2026-11-01T00:00:00+09:00");
		const id = (at: number) => String((BigInt(at) - 1420070400000n) << 22n);
		expect(searchUrl.searchParams.get("min_id")).toBe(id(from - 1));
		expect(searchUrl.searchParams.get("max_id")).toBe(
			id(from + 24 * 60 * 60 * 1000),
		);
	});

	it("索引がまだ無い 202 は、待つよう伝えて断る", async () => {
		const { fetcher } = routes(() =>
			json({ message: "Index not yet available", retry_after: 2 }, 202),
		);
		const search = new DiscordMessageSearch({
			botToken: "bot",
			guildId: "900",
			fetch: fetcher,
			locale: ja,
		});
		await expect(search.search(query, discordUser)).rejects.toThrow(
			"索引をまだ作っています",
		);
	});

	it("英語のスレッドでは理由を英語で返す", async () => {
		const { fetcher } = routes(() =>
			json({ message: "Index not yet available", retry_after: 2 }, 202),
		);
		const search = new DiscordMessageSearch({
			botToken: "bot",
			guildId: "900",
			fetch: fetcher,
			locale: en,
		});

		await expect(search.search(query, discordUser)).rejects.toThrow(
			new ChatSearchError(
				"Discord is still indexing this server's posts. Wait a little and try again",
			),
		);
	});
});
