import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ChatIngress,
	type ChatThread,
	type ThreadHandle,
	type ThreadLocation,
} from "../chat/ingress";
import type { ConversationTurn } from "../conversation/conversation";
import { type AccessSettings, DEFAULT_ACCESS } from "../settings/store";
import type { Env, Platform } from "../types";
import { type MembershipCache, membershipFor } from "./membership";

const GUILD = "1200000000000000000";
const TEAM = "T0HOME";
const slackTeam = async () => TEAM;

function location(platform: Platform): ThreadLocation {
	return { channel: { platform, channelId: "C1" }, url: "https://example.com" };
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

function setup(
	env: Partial<Env>,
	answer: (url: URL, init: RequestInit | undefined) => Response,
	access: Partial<AccessSettings> = {},
) {
	let time = 0;
	const cache: MembershipCache = new Map();
	const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
		answer(new URL(String(input)), init),
	);
	const check = membershipFor(env, {
		access: async () => ({ ...DEFAULT_ACCESS, ...access }),
		slackTeam,
		fetch: fetcher as unknown as typeof fetch,
		now: () => time,
		cache,
	});
	return {
		fetcher,
		cache,
		advance: (ms: number) => {
			time += ms;
		},
		may: (platform: Platform, userId: string) =>
			check({ platform, userId }, location(platform)),
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("membershipFor", () => {
	describe("Slack", () => {
		const slackUser = (user: Record<string, unknown>) => () =>
			json({ ok: true, user: { id: "U1", team_id: TEAM, ...user } });

		it("通常のメンバーは使える。users.info を bot トークンで呼ぶ", async () => {
			const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, slackUser({}));
			expect(await t.may("slack", "U1")).toBe(true);
			const [url, init] = t.fetcher.mock.calls[0];
			expect(String(url)).toBe("https://slack.com/api/users.info?user=U1");
			expect(new Headers(init?.headers).get("Authorization")).toBe(
				"Bearer xoxb-1",
			);
		});

		it("削除済みのユーザーは使えない", async () => {
			const t = setup(
				{ SLACK_BOT_TOKEN: "xoxb-1" },
				slackUser({ deleted: true }),
				{
					slackAllowGuests: true,
				},
			);
			expect(await t.may("slack", "U1")).toBe(false);
		});

		it.each([
			["別の workspace の人", { team_id: "T0OTHER" }],
			["Slack が is_stranger とする人", { is_stranger: true }],
			[
				"別の組織の Enterprise Grid の人",
				{
					team_id: "T0OTHER",
					enterprise_user: { enterprise_id: "E0OTHER", teams: ["T0OTHER"] },
				},
			],
			["team_id の無い人", { team_id: undefined }],
		])(
			"%s（Slack Connect の社外の人）は、ゲストを許していても使えない",
			async (_, flags) => {
				const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, slackUser(flags), {
					slackAllowGuests: true,
				});
				expect(await t.may("slack", "U1")).toBe(false);
			},
		);

		it("Enterprise Grid で、bot の workspace に入っている同じ組織の人は使える", async () => {
			const t = setup(
				{ SLACK_BOT_TOKEN: "xoxb-1" },
				slackUser({
					team_id: "T0SIBLING",
					enterprise_user: {
						enterprise_id: "E0HOME",
						teams: ["T0SIBLING", TEAM],
					},
				}),
			);
			expect(await t.may("slack", "U1")).toBe(true);
		});

		it("bot の workspace が分からなければ使えず、ログに残して次で聞き直す", async () => {
			const errors = vi.spyOn(console, "error").mockImplementation(() => {});
			const check = membershipFor(
				{ SLACK_BOT_TOKEN: "xoxb-1" },
				{
					access: async () => DEFAULT_ACCESS,
					slackTeam: async () => {
						throw new Error("auth.test failed");
					},
					fetch: (async () => slackUser({})()) as unknown as typeof fetch,
					cache: new Map(),
				},
			);
			expect(
				await check({ platform: "slack", userId: "U1" }, location("slack")),
			).toBe(false);
			expect(errors).toHaveBeenCalled();
		});

		it.each([
			["マルチチャンネルゲスト", { is_restricted: true }],
			["シングルチャンネルゲスト", { is_ultra_restricted: true }],
		])("%sはゲストを許す設定のときだけ使える", async (_, flags) => {
			expect(
				await setup({ SLACK_BOT_TOKEN: "xoxb-1" }, slackUser(flags)).may(
					"slack",
					"U1",
				),
			).toBe(false);
			expect(
				await setup({ SLACK_BOT_TOKEN: "xoxb-1" }, slackUser(flags), {
					slackAllowGuests: true,
				}).may("slack", "U1"),
			).toBe(true);
		});

		it("ゲストでなければアクセスの設定を読まない", async () => {
			const t = membershipFor(
				{ SLACK_BOT_TOKEN: "xoxb-1" },
				{
					access: async () => {
						throw new Error("not to be read");
					},
					slackTeam,
					fetch: (async () => slackUser({})()) as unknown as typeof fetch,
					cache: new Map(),
				},
			);
			expect(
				await t({ platform: "slack", userId: "U1" }, location("slack")),
			).toBe(true);
		});

		it("アクセスの設定が読めなければゲストは使えず、ログに残す", async () => {
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			const t = membershipFor(
				{ SLACK_BOT_TOKEN: "xoxb-1" },
				{
					access: async () => {
						throw new Error("D1 is down");
					},
					slackTeam,
					fetch: (async () =>
						slackUser({ is_restricted: true })()) as unknown as typeof fetch,
					cache: new Map(),
				},
			);
			expect(
				await t({ platform: "slack", userId: "U1" }, location("slack")),
			).toBe(false);
			expect(error).toHaveBeenCalled();
		});

		it("user_not_found なら使えず、その答えは覚える", async () => {
			const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, () =>
				json({ ok: false, error: "user_not_found" }),
			);
			expect(await t.may("slack", "U1")).toBe(false);
			expect(await t.may("slack", "U1")).toBe(false);
			expect(t.fetcher).toHaveBeenCalledTimes(1);
		});

		it.each([
			["ok: false", () => json({ ok: false, error: "ratelimited" })],
			["HTTP エラー", () => new Response("busy", { status: 503 })],
			["JSON でない応答", () => new Response("<html>")],
			["user の無い応答", () => json({ ok: true })],
			[
				"通信の失敗",
				() => {
					throw new TypeError("network down");
				},
			],
		])(
			"API の失敗（%s）では使えず、ログに残して次で聞き直す",
			async (_, answer) => {
				const errors = vi.spyOn(console, "error").mockImplementation(() => {});
				const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, answer);
				expect(await t.may("slack", "U1")).toBe(false);
				expect(errors).toHaveBeenCalledWith(
					expect.stringContaining("slack user U1"),
					expect.anything(),
				);
				expect(t.cache.size).toBe(0);
				expect(await t.may("slack", "U1")).toBe(false);
				expect(t.fetcher).toHaveBeenCalledTimes(2);
			},
		);

		it("SLACK_BOT_TOKEN が無ければ API を呼ばずに使えない", async () => {
			const errors = vi.spyOn(console, "error").mockImplementation(() => {});
			const t = setup({}, slackUser({}));
			expect(await t.may("slack", "U1")).toBe(false);
			expect(t.fetcher).not.toHaveBeenCalled();
			expect(errors).toHaveBeenCalled();
		});
	});

	describe("Discord", () => {
		const env = { DISCORD_BOT_TOKEN: "bot-1", DISCORD_GUILD_ID: GUILD };
		const member = (roles: string[]) => () =>
			json({ user: { id: "D1" }, roles });

		it("guild のメンバーは使える。メンバーの API を Bot トークンで呼ぶ", async () => {
			const t = setup(env, member([]));
			expect(await t.may("discord", "D1")).toBe(true);
			const [url, init] = t.fetcher.mock.calls[0];
			expect(String(url)).toBe(
				`https://discord.com/api/v10/guilds/${GUILD}/members/D1`,
			);
			expect(new Headers(init?.headers).get("Authorization")).toBe("Bot bot-1");
		});

		it("guild にいない人（404）は使えない", async () => {
			const t = setup(env, () =>
				json({ message: "Unknown Member", code: 10007 }, 404),
			);
			expect(await t.may("discord", "D1")).toBe(false);
		});

		it("使えるロールが一つでも重なれば使える", async () => {
			const t = setup(env, member(["999", "222"]), {
				discordAllowedRoles: ["111", "222"],
			});
			expect(await t.may("discord", "D1")).toBe(true);
		});

		it("使えるロールを一つも持たなければ使えない", async () => {
			const t = setup(env, member(["999"]), {
				discordAllowedRoles: ["111", "222"],
			});
			expect(await t.may("discord", "D1")).toBe(false);
		});

		it.each([
			["HTTP エラー", () => new Response("", { status: 500 })],
			["ロールの無い応答", () => json({ user: { id: "D1" } })],
		])("API の失敗（%s）では使えず、ログに残す", async (_, answer) => {
			const errors = vi.spyOn(console, "error").mockImplementation(() => {});
			const t = setup(env, answer);
			expect(await t.may("discord", "D1")).toBe(false);
			expect(errors).toHaveBeenCalledWith(
				expect.stringContaining("discord user D1"),
				expect.anything(),
			);
			expect(t.cache.size).toBe(0);
		});

		it("DISCORD_GUILD_ID が無ければ API を呼ばずに使えない", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			const t = setup({ DISCORD_BOT_TOKEN: "bot-1" }, member([]));
			expect(await t.may("discord", "D1")).toBe(false);
			expect(t.fetcher).not.toHaveBeenCalled();
		});
	});

	it("Teams はいつでも使え、API を呼ばない", async () => {
		const t = setup({}, () => json({}));
		expect(await t.may("teams", "29:alice")).toBe(true);
		expect(t.fetcher).not.toHaveBeenCalled();
	});

	describe("キャッシュ", () => {
		it("同じ人の答えは 5 分のあいだ API を呼ばずに返し、過ぎたら聞き直す", async () => {
			const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, () =>
				json({ ok: true, user: { id: "U1", team_id: TEAM } }),
			);
			expect(await t.may("slack", "U1")).toBe(true);
			t.advance(5 * 60 * 1000 - 1);
			expect(await t.may("slack", "U1")).toBe(true);
			expect(t.fetcher).toHaveBeenCalledTimes(1);
			t.advance(1);
			expect(await t.may("slack", "U1")).toBe(true);
			expect(t.fetcher).toHaveBeenCalledTimes(2);
		});

		it("人ごと・プラットフォームごとに別々に覚える", async () => {
			const t = setup(
				{
					SLACK_BOT_TOKEN: "xoxb-1",
					DISCORD_BOT_TOKEN: "bot-1",
					DISCORD_GUILD_ID: GUILD,
				},
				(url) =>
					url.hostname === "slack.com"
						? json({ ok: true, user: { id: "X" } })
						: json({ roles: [] }),
			);
			await t.may("slack", "U1");
			await t.may("slack", "U2");
			await t.may("discord", "U1");
			await t.may("slack", "U1");
			expect(t.fetcher).toHaveBeenCalledTimes(3);
		});

		it("同時に来た同じ人の確認では API を一度だけ呼ぶ", async () => {
			const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, () =>
				json({ ok: true, user: { id: "U1", team_id: TEAM } }),
			);
			expect(
				await Promise.all([t.may("slack", "U1"), t.may("slack", "U1")]),
			).toEqual([true, true]);
			expect(t.fetcher).toHaveBeenCalledTimes(1);
		});
	});
});

describe("ChatIngress につないだとき", () => {
	/**
	 * An ingress whose `membership` is `membershipFor(env)` over `answer`, with one thread `threadId` whose turns
	 * are answered 「了解です」. What reaches the conversation and the thread is kept in `turns` and `posted`.
	 */
	function connected(
		env: Partial<Env>,
		threadId: string,
		answer: (url: URL) => Response,
		access: Partial<AccessSettings> = {},
	) {
		const turns: ConversationTurn[] = [];
		const posted: string[] = [];
		const reactions: string[] = [];
		let subscribed = false;
		const handle: ThreadHandle = {
			locale: () => "ja",
			converse: async (turn) => {
				turns.push(turn);
				return {
					text: "了解です",
					ephemeral: null,
					posts: [],
					toolCalls: [],
					card: null,
				};
			},
			rememberCard: () => undefined,
			rememberDecisionCard: () => undefined,
			rememberHandoverCard: () => undefined,
			rememberBookingCard: () => undefined,
			rememberMeetingCard: () => undefined,
			rememberCalendarChangeCard: () => undefined,
			rememberImageCard: () => undefined,
			rememberImages: () => undefined,
			imageRequest: () => null,
			completeImageRequest: () => ({ kind: "rejected", reason: "not used" }),
			writeImageDraft: async () => null,
			retryImageRequest: () => ({ kind: "rejected", reason: "" }),
			closeImageRedraws: () => [],
			drawImageRequest: async () => ({ request: null, posts: [] }),
			pressQuestionButton: async () => ({ kind: "unregistered" }),
			pressDecisionButton: async () => ({ kind: "unregistered" }),
			pressHandoverButton: async () => ({ kind: "unregistered" }),
			pressBookingButton: async () => ({ kind: "rejected", reason: "unused" }),
			pressMeetingButton: async () => ({ kind: "rejected", reason: "unused" }),
			pressCalendarChangeButton: async () => ({
				kind: "rejected",
				reason: "unused",
			}),
			pressMeetingPrepButton: () => ({ kind: "rejected", reason: "unused" }),
			receivePlannerResult: async () => [],
			receiveResult: async () => [],
			receiveGitHubEvent: async () => [],
		};
		const ingress = new ChatIngress({
			threads: async () => handle,
			poster: () => {
				throw new Error("nothing is posted outside of the thread here");
			},
			membership: membershipFor(env, {
				access: async () => ({ ...DEFAULT_ACCESS, ...access }),
				slackTeam,
				fetch: (async (input: RequestInfo | URL) =>
					answer(new URL(String(input)))) as unknown as typeof fetch,
				cache: new Map(),
			}),
		});
		const thread: ChatThread = {
			id: threadId,
			post: async (message) => {
				posted.push(message.markdown);
			},
			postEphemeral: async () => null,
			subscribe: async () => {
				subscribed = true;
			},
			unsubscribe: async () => {
				subscribed = false;
			},
			adapter: {
				addReaction: async (_to, messageId) => {
					reactions.push(messageId);
				},
				removeReaction: async () => undefined,
			},
		};
		const mention = (userId: string, text: string) =>
			ingress.mention(thread, {
				id: "1",
				text,
				isMention: true,
				author: { userId },
			});
		return {
			mention,
			turns,
			posted,
			reactions,
			subscribed: () => subscribed,
		};
	}

	describe("Slack", () => {
		const threadId = "slack:C0DEV:1700000000.000100";
		const slack = (user: Record<string, unknown>) => () =>
			json({ ok: true, user: { id: "U1", team_id: TEAM, ...user } });

		it("通常のメンバーのメンションには返事をする", async () => {
			const t = connected({ SLACK_BOT_TOKEN: "xoxb-1" }, threadId, slack({}));
			await t.mention("U1", "<@U0AGENT> 直して");
			expect(t.turns.map((turn) => turn.posts)).toEqual([["直して"]]);
			expect(t.posted).toEqual(["了解です"]);
			expect(t.subscribed()).toBe(true);
		});

		it("ゲストを許していなければ、ゲストのメンションには何も返さずログに残す", async () => {
			const info = vi.spyOn(console, "info").mockImplementation(() => {});
			const t = connected(
				{ SLACK_BOT_TOKEN: "xoxb-1" },
				threadId,
				slack({ is_restricted: true }),
			);
			await t.mention("U1", "<@U0AGENT> 予約して");
			expect(t.turns).toEqual([]);
			expect(t.posted).toEqual([]);
			expect(t.reactions).toEqual([]);
			expect(t.subscribed()).toBe(false);
			expect(info).toHaveBeenCalledWith(expect.stringContaining("U1"));
		});

		it("Slack Connect の社外の人のメンションには、何も返さずログに残す", async () => {
			const info = vi.spyOn(console, "info").mockImplementation(() => {});
			const t = connected(
				{ SLACK_BOT_TOKEN: "xoxb-1" },
				threadId,
				slack({ team_id: "T0OTHER", is_stranger: true }),
				{ slackAllowGuests: true },
			);
			await t.mention("U1", "<@U0AGENT> 直して");
			expect(t.turns).toEqual([]);
			expect(t.posted).toEqual([]);
			expect(t.reactions).toEqual([]);
			expect(info).toHaveBeenCalledWith(expect.stringContaining("U1"));
		});

		it("ゲストを許していれば、ゲストにも返事をする", async () => {
			const t = connected(
				{ SLACK_BOT_TOKEN: "xoxb-1" },
				threadId,
				slack({ is_ultra_restricted: true }),
				{ slackAllowGuests: true },
			);
			await t.mention("U1", "<@U0AGENT> 直して");
			expect(t.posted).toEqual(["了解です"]);
		});
	});

	describe("Discord", () => {
		const dm = "discord:@me:1300000000000000000";
		const env = { DISCORD_BOT_TOKEN: "bot-1", DISCORD_GUILD_ID: GUILD };

		it("guild のメンバーが DM すると返事をする", async () => {
			const t = connected(env, dm, () => json({ roles: [] }));
			await t.mention("D1", "店を探して");
			expect(t.posted).toEqual(["了解です"]);
		});

		it("guild にいない人の DM には何も返さない", async () => {
			vi.spyOn(console, "info").mockImplementation(() => {});
			const t = connected(env, dm, () =>
				json({ message: "Unknown Member", code: 10007 }, 404),
			);
			await t.mention("D1", "店を探して");
			expect(t.turns).toEqual([]);
			expect(t.posted).toEqual([]);
		});

		it("使えるロールに無いロールだけの人には何も返さない", async () => {
			vi.spyOn(console, "info").mockImplementation(() => {});
			const t = connected(env, dm, () => json({ roles: ["999"] }), {
				discordAllowedRoles: ["111"],
			});
			await t.mention("D1", "店を探して");
			expect(t.turns).toEqual([]);
			expect(t.posted).toEqual([]);
		});
	});
});
