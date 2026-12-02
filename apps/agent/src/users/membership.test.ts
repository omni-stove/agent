import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadLocation } from "../chat/ingress";
import type { Env, Platform } from "../types";
import { type MembershipCache, membershipFor } from "./membership";

const GUILD = "1200000000000000000";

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
) {
	let time = 0;
	const cache: MembershipCache = new Map();
	const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
		answer(new URL(String(input)), init),
	);
	const check = membershipFor(env, {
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
			json({ ok: true, user: { id: "U1", ...user } });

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
				{ SLACK_BOT_TOKEN: "xoxb-1", SLACK_ALLOW_GUESTS: "true" },
				slackUser({ deleted: true }),
			);
			expect(await t.may("slack", "U1")).toBe(false);
		});

		it.each([
			["マルチチャンネルゲスト", { is_restricted: true }],
			["シングルチャンネルゲスト", { is_ultra_restricted: true }],
		])("%sは SLACK_ALLOW_GUESTS が true のときだけ使える", async (_, flags) => {
			expect(
				await setup({ SLACK_BOT_TOKEN: "xoxb-1" }, slackUser(flags)).may(
					"slack",
					"U1",
				),
			).toBe(false);
			expect(
				await setup(
					{ SLACK_BOT_TOKEN: "xoxb-1", SLACK_ALLOW_GUESTS: "false" },
					slackUser(flags),
				).may("slack", "U1"),
			).toBe(false);
			expect(
				await setup(
					{ SLACK_BOT_TOKEN: "xoxb-1", SLACK_ALLOW_GUESTS: "true" },
					slackUser(flags),
				).may("slack", "U1"),
			).toBe(true);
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

		it("DISCORD_ALLOWED_ROLES のロールが一つでも重なれば使える", async () => {
			const t = setup(
				{ ...env, DISCORD_ALLOWED_ROLES: " 111 , 222 " },
				member(["999", "222"]),
			);
			expect(await t.may("discord", "D1")).toBe(true);
		});

		it("DISCORD_ALLOWED_ROLES のロールを一つも持たなければ使えない", async () => {
			const t = setup(
				{ ...env, DISCORD_ALLOWED_ROLES: "111,222" },
				member(["999"]),
			);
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
				json({ ok: true, user: { id: "U1" } }),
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
				json({ ok: true, user: { id: "U1" } }),
			);
			expect(
				await Promise.all([t.may("slack", "U1"), t.may("slack", "U1")]),
			).toEqual([true, true]);
			expect(t.fetcher).toHaveBeenCalledTimes(1);
		});
	});
});
