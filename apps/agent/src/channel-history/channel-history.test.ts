import { describe, expect, it } from "vitest";
import { MAX_CHANNEL_POSTS, SlackChannelHistory } from "./slack";
import {
	type ChannelHistory,
	ChannelHistoryError,
	type ChannelHistoryRequest,
	type ChannelPost,
	type ChannelRead,
	MAX_HISTORY_CHANNELS,
} from "./types";
import { unansweredMentions } from "./unanswered";

const DAY = 24 * 60 * 60 * 1000;
// 2026-12-15 00:00 in Asia/Tokyo.
const FROM = Date.UTC(2026, 11, 14, 15);
const UNTIL = FROM + 7 * DAY;

const ME = "U0ME";
const BOB = "U0BOB";

/** Slack's `ts` of the instant `at` (Unix epoch milliseconds). */
const ts = (at: number) => (at / 1000).toFixed(6);

interface FakeMessage {
	ts: string;
	text?: string;
	user?: string;
	subtype?: string;
	thread_ts?: string;
	reply_count?: number;
	latest_reply?: string;
	reactions?: { name: string; users: string[] }[];
}

interface FakeChannel {
	info: Record<string, unknown>;
	/** Top-level posts, in any order. */
	history?: FakeMessage[];
	/** Each thread's posts by its first post's `ts`, the first post included. */
	replies?: Record<string, FakeMessage[]>;
	members?: string[];
}

const publicChannel = (id: string, name: string) => ({
	id,
	name,
	is_channel: true,
	is_member: true,
});

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});

/**
 * A fake Slack Web API over `channels`, paging by the `limit` asked. `limited` answers 429 to the calls it returns
 * a `Retry-After` for, in seconds.
 */
function fakeSlack(
	channels: Record<string, FakeChannel>,
	options: {
		guests?: string[];
		limited?: (method: string, url: URL) => number | null;
	} = {},
) {
	const calls: URL[] = [];
	const fetcher = (async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		calls.push(url);
		const method = url.pathname.replace("/api/", "");
		const params = url.searchParams;
		const retry = options.limited?.(method, url) ?? null;
		if (retry !== null) {
			return json({ ok: false, error: "ratelimited" }, 429, {
				"Retry-After": String(retry),
			});
		}
		const page = <T>(items: T[]) => {
			const start = Number(params.get("cursor") || "0");
			const limit = Number(params.get("limit") || "100");
			const next = start + limit < items.length ? String(start + limit) : "";
			return {
				items: items.slice(start, start + limit),
				meta: { next_cursor: next },
				has_more: next !== "",
			};
		};
		if (method === "users.info") {
			const user = params.get("user") ?? "";
			return json({
				ok: true,
				user: {
					profile: { display_name: user === ME ? "Me" : "Bob" },
					is_restricted: options.guests?.includes(user) ?? false,
				},
			});
		}
		if (method === "conversations.list") {
			const listed = page(
				Object.values(channels)
					.map((channel) => channel.info)
					.filter((info) => info.is_channel === true && !info.is_private),
			);
			return json({
				ok: true,
				channels: listed.items,
				response_metadata: listed.meta,
			});
		}
		const channel = channels[params.get("channel") ?? ""];
		if (channel === undefined) {
			return json({ ok: false, error: "channel_not_found" });
		}
		switch (method) {
			case "conversations.info":
				return json({ ok: true, channel: channel.info });
			case "conversations.members":
				return json({ ok: true, members: channel.members ?? [] });
			case "conversations.history": {
				const oldest = Number(params.get("oldest") ?? "0");
				const latest = Number(params.get("latest") ?? "Infinity");
				const listed = page(
					(channel.history ?? [])
						.filter((m) => Number(m.ts) > oldest && Number(m.ts) < latest)
						.sort((a, b) => Number(b.ts) - Number(a.ts)),
				);
				return json({
					ok: true,
					messages: listed.items,
					has_more: listed.has_more,
					response_metadata: listed.meta,
				});
			}
			case "conversations.replies": {
				const thread = channel.replies?.[params.get("ts") ?? ""] ?? [];
				const listed = page(thread);
				return json({
					ok: true,
					messages: listed.items,
					has_more: listed.has_more,
					response_metadata: listed.meta,
				});
			}
		}
		throw new Error(`unexpected ${url}`);
	}) as typeof fetch;
	return { fetcher, calls };
}

function reader(
	fetcher: typeof fetch,
	sleeps: number[] = [],
	locale: "ja" | "en" = "ja",
) {
	return new SlackChannelHistory({
		botToken: "xoxb-test",
		locale: () => locale,
		fetch: fetcher,
		sleep: async (ms) => {
			sleeps.push(ms);
		},
	});
}

const request = (
	channels: string[],
	extra: Partial<ChannelHistoryRequest> = {},
): ChannelHistoryRequest => ({
	requesterId: ME,
	channels,
	from: FROM,
	until: UNTIL,
	...extra,
});

describe("SlackChannelHistory: 期間の投稿", () => {
	const threadStart = ts(FROM - 5 * DAY);
	const dev: FakeChannel = {
		info: publicChannel("C0DEV00001", "dev"),
		history: [
			{ ts: ts(FROM - 3 * DAY), user: BOB, text: "期間より前の投稿" },
			{
				ts: threadStart,
				user: BOB,
				text: "期間より前に始まったスレッド",
				reply_count: 2,
				latest_reply: ts(FROM + DAY),
			},
			{ ts: ts(FROM + 2 * DAY), user: ME, text: "期間中の投稿" },
			{ ts: ts(FROM + 3 * DAY), subtype: "channel_join", user: BOB },
		],
		replies: {
			[threadStart]: [
				{ ts: threadStart, user: BOB, text: "期間より前に始まったスレッド" },
				{
					ts: ts(FROM - 4 * DAY),
					user: ME,
					thread_ts: threadStart,
					text: "期間より前の返信",
				},
				{
					ts: ts(FROM + DAY),
					user: BOB,
					thread_ts: threadStart,
					text: "期間中の新しい返信",
				},
			],
		},
	};

	it("期間より前に始まったスレッドの、期間中の返信を親の投稿とあわせて古い順に返す", async () => {
		const { fetcher, calls } = fakeSlack({ C0DEV00001: dev });

		const history = await reader(fetcher).read(request(["C0DEV00001"]));

		expect(history.unreadable).toEqual([]);
		const [channel] = history.channels;
		expect(channel).toMatchObject({
			asked: "C0DEV00001",
			id: "C0DEV00001",
			name: "dev",
			truncated: false,
		});
		expect(
			channel.posts.map((post) => [post.text, post.period, post.authorName]),
		).toEqual([
			["期間より前に始まったスレッド", "before", "Bob"],
			["期間中の新しい返信", "during", "Bob"],
			["期間中の投稿", "during", "Me"],
		]);
		expect(channel.posts[1]).toMatchObject({
			threadId: threadStart,
			link: `https://slack.com/archives/C0DEV00001/p${ts(FROM + DAY).replace(".", "")}?thread_ts=${threadStart}&cid=C0DEV00001`,
		});
		const historyCall = calls.find(
			(url) => url.pathname === "/api/conversations.history",
		);
		expect(Number(historyCall?.searchParams.get("oldest"))).toBe(
			(FROM - 14 * DAY) / 1000,
		);
	});

	it("名前で頼まれたチャンネルを公開チャンネルの一覧から探し、無ければ見つからないと返す", async () => {
		const { fetcher } = fakeSlack({ C0DEV00001: dev });

		const history = await reader(fetcher).read(
			request(["#dev", "<#C0DEV00001|dev>", "nothing"]),
		);

		expect(history.channels.map((channel) => channel.asked)).toEqual(["#dev"]);
		expect(history.unreadable).toEqual([
			{ asked: "nothing", kind: "not_found", reason: expect.any(String) },
		]);
	});

	it("投稿した人で絞ると、その人の期間中の投稿だけを返す", async () => {
		const { fetcher } = fakeSlack({ C0DEV00001: dev });

		const history = await reader(fetcher).read(
			request(["C0DEV00001"], { authorId: BOB }),
		);

		expect(history.channels[0].posts.map((post) => post.text)).toEqual([
			"期間中の新しい返信",
		]);
	});

	it("期間中の投稿が上限を超えたら古いものを除き、切ったことを返す", async () => {
		const { fetcher } = fakeSlack({
			C0BUSY0001: {
				info: publicChannel("C0BUSY0001", "busy"),
				history: Array.from({ length: MAX_CHANNEL_POSTS + 1 }, (_, i) => ({
					ts: ts(FROM + i * 60_000),
					user: BOB,
					text: `post ${i}`,
				})),
			},
		});

		const history = await reader(fetcher).read(request(["C0BUSY0001"]));

		const [channel] = history.channels;
		expect(channel.truncated).toBe(true);
		expect(channel.posts).toHaveLength(MAX_CHANNEL_POSTS);
		expect(channel.posts[0].text).toBe("post 1");
	});
});

describe("SlackChannelHistory: 読まないチャンネル", () => {
	it("非公開・DM・社外と共有のチャンネルを断り、Bot がいないチャンネルには招待の仕方を返す", async () => {
		const { fetcher, calls } = fakeSlack({
			C0PRIV0001: {
				info: { id: "C0PRIV0001", is_channel: true, is_private: true },
			},
			D0DIRECT01: { info: { id: "D0DIRECT01", is_im: true } },
			C0SHARED01: {
				info: {
					...publicChannel("C0SHARED01", "shared"),
					is_ext_shared: true,
				},
			},
			C0AWAY0001: {
				info: { ...publicChannel("C0AWAY0001", "away"), is_member: false },
			},
		});

		const history = await reader(fetcher).read(
			request(["C0PRIV0001", "D0DIRECT01", "C0SHARED01", "C0AWAY0001"]),
		);

		expect(history.channels).toEqual([]);
		expect(history.unreadable.map(({ asked, kind }) => [asked, kind])).toEqual([
			["C0PRIV0001", "refused"],
			["D0DIRECT01", "refused"],
			["C0SHARED01", "refused"],
			["C0AWAY0001", "not_member"],
		]);
		expect(history.unreadable[0].reason).toContain("非公開チャンネル");
		expect(history.unreadable[3].reason).toContain("/invite");
		expect(
			calls.some((url) => url.pathname === "/api/conversations.history"),
		).toBe(false);
	});

	it("ゲストが参加していない公開チャンネルは断る", async () => {
		const { fetcher } = fakeSlack(
			{
				C0DEV00001: {
					info: publicChannel("C0DEV00001", "dev"),
					members: [BOB],
				},
			},
			{ guests: [ME] },
		);

		const history = await reader(fetcher).read(request(["C0DEV00001"]));

		expect(history.unreadable).toMatchObject([
			{ asked: "C0DEV00001", kind: "refused" },
		]);
	});

	it("一度に読めるチャンネルの数や日数を超えた頼みを断る", async () => {
		const { fetcher } = fakeSlack({});
		const slack = reader(fetcher);

		const tooMany = await slack
			.read(
				request(
					Array.from(
						{ length: MAX_HISTORY_CHANNELS + 1 },
						(_, i) => `C0CHAN000${i}`,
					),
				),
			)
			.catch((error: unknown) => error);
		const tooLong = await slack
			.read(request(["C0DEV00001"], { until: FROM + 32 * DAY }))
			.catch((error: unknown) => error);

		expect(tooMany).toBeInstanceOf(ChannelHistoryError);
		expect(tooMany).toMatchObject({ input: true });
		expect(tooLong).toBeInstanceOf(ChannelHistoryError);
		expect(tooLong).toMatchObject({ input: true });
	});
});

describe("SlackChannelHistory: 呼び出し回数の上限", () => {
	const channels = {
		C0ONE00001: {
			info: publicChannel("C0ONE00001", "one"),
			history: [{ ts: ts(FROM + DAY), user: BOB, text: "one" }],
		},
		C0TWO00001: {
			info: publicChannel("C0TWO00001", "two"),
			history: [{ ts: ts(FROM + DAY), user: BOB, text: "two" }],
		},
		C0THREE001: {
			info: publicChannel("C0THREE001", "three"),
			history: [{ ts: ts(FROM + DAY), user: BOB, text: "three" }],
		},
	};

	it("Retry-After だけ待ってから読み直す", async () => {
		let limitedOnce = false;
		const { fetcher } = fakeSlack(channels, {
			limited: (method) => {
				if (method === "conversations.history" && !limitedOnce) {
					limitedOnce = true;
					return 2;
				}
				return null;
			},
		});
		const sleeps: number[] = [];

		const history = await reader(fetcher, sleeps).read(
			request(["C0ONE00001"]),
		);

		expect(sleeps).toEqual([2000]);
		expect(history.channels[0].posts.map((post) => post.text)).toEqual([
			"one",
		]);
	});

	it("待ちきれなければ、そこまでに読んだチャンネルと読めなかったチャンネルを返す", async () => {
		const { fetcher } = fakeSlack(channels, {
			limited: (method, url) =>
				method === "conversations.history" &&
				url.searchParams.get("channel") === "C0TWO00001"
					? 120
					: null,
		});
		const sleeps: number[] = [];

		const history = await reader(fetcher, sleeps).read(
			request(["C0ONE00001", "C0TWO00001", "C0THREE001"]),
		);

		expect(sleeps).toEqual([]);
		expect(history.channels.map((channel) => channel.id)).toEqual([
			"C0ONE00001",
		]);
		expect(history.unreadable).toMatchObject([
			{ asked: "C0TWO00001", kind: "rate_limited" },
			{ asked: "C0THREE001", kind: "rate_limited" },
		]);
	});
});

describe("unansweredMentions", () => {
	const post = (
		id: number,
		fields: Partial<ChannelPost> = {},
	): ChannelPost => ({
		id: ts(FROM + id * 60_000),
		threadId: null,
		authorId: BOB,
		authorName: "Bob",
		text: "",
		postedAt: new Date(FROM + id * 60_000).toISOString(),
		link: `https://slack.com/archives/C0DEV00001/p${id}`,
		reactions: [],
		replyCount: 0,
		period: "during",
		...fields,
	});
	const historyOf = (posts: ChannelPost[]): ChannelHistory => ({
		channels: [
			{
				asked: "#dev",
				id: "C0DEV00001",
				name: "dev",
				link: "https://slack.com/archives/C0DEV00001",
				posts,
				truncated: false,
			} satisfies ChannelRead,
		],
		unreadable: [],
	});
	const texts = (history: ChannelHistory) =>
		unansweredMentions(history, ME).map(({ post }) => post.text);

	it("本人へのメンションのうち、本人が後で同じスレッドに返信した・リアクションしたものを除く", () => {
		const replied = post(1, { text: `<@${ME}> 返信済み`, replyCount: 1 });
		const history = historyOf([
			{ ...replied, threadId: replied.id },
			post(2, {
				text: `<@${ME}|me> リアクション済み`,
				reactions: [{ name: "eyes", userIds: [ME] }],
			}),
			post(3, { text: `<@${ME}> 未返信` }),
			post(4, { authorId: ME, threadId: replied.id, text: "返信" }),
			post(5, { text: `<@${ME}> 別のスレッドにだけ返信された` }),
			post(6, { authorId: ME, text: "スレッドの外の投稿" }),
		]);

		expect(texts(history)).toEqual([
			`<@${ME}> 未返信`,
			`<@${ME}> 別のスレッドにだけ返信された`,
		]);
	});

	it("グループや @channel、本人の投稿、期間外の投稿は数えない", () => {
		const history = historyOf([
			post(1, { text: "<!channel> 全員へ" }),
			post(2, { text: "<!here> いる人へ" }),
			post(3, { text: "<!subteam^S0DEV|@dev> チームへ" }),
			post(4, { authorId: ME, text: `<@${ME}> 自分宛てのメモ` }),
			post(5, { text: `<@${ME}> 期間より前`, period: "before" }),
			post(6, { text: `<@${BOB}> ほかの人宛て` }),
		]);

		expect(texts(history)).toEqual([]);
	});

	it("期間の後に本人がスレッドで返信していれば返信済みとする", () => {
		const start = post(1, { text: "相談", replyCount: 2, period: "before" });
		const history = historyOf([
			{ ...start, threadId: start.id },
			post(2, { threadId: start.id, text: `<@${ME}> どう？` }),
			post(3, {
				threadId: start.id,
				authorId: ME,
				text: "見ます",
				period: "after",
			}),
		]);

		expect(texts(history)).toEqual([]);
	});
});
