import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { type AccessSettings, DEFAULT_ACCESS } from "../settings/store";
import type { ChatUser, Env, Platform } from "../types";
import {
	type AdminRoster,
	anyAdmin,
	D1AdminRoster,
	rootAdminCheckFor,
} from "./admins";

const GUILD = "1200000000000000000";
const ADMINISTRATOR = String(1 << 3);
const MANAGE_GUILD = String(1 << 5);
const SEND_MESSAGES = String(1 << 11);
const TEAM = "T0HOME";

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});

function setup(
	env: Partial<Env>,
	answer: (url: URL) => Response = () => json({}, 500),
	access: Partial<AccessSettings> = {},
) {
	const fetcher = vi.fn(async (input: RequestInfo | URL) =>
		answer(new URL(String(input))),
	);
	const check = rootAdminCheckFor(env, {
		access: async () => ({ ...DEFAULT_ACCESS, ...access }),
		slackTeam: async () => TEAM,
		fetch: fetcher as unknown as typeof fetch,
	});
	return {
		fetcher,
		isAdmin: (platform: Platform, userId: string) =>
			check({ platform, userId }),
		listed: async (platform: Platform) =>
			((await check.list?.(platform)) ?? []).map((user) => user.userId),
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("rootAdminCheckFor", () => {
	describe("Slack", () => {
		const slackUser = (user: Record<string, unknown>) => () =>
			json({ ok: true, user: { id: "U1", team_id: TEAM, ...user } });

		it.each([
			["管理者", { is_admin: true }],
			["オーナー", { is_owner: true }],
		])(
			"ワークスペースの%sは管理者。users.info を bot トークンで呼ぶ",
			async (_, flags) => {
				const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, slackUser(flags));
				expect(await t.isAdmin("slack", "U1")).toBe(true);
				const [url, init] = t.fetcher.mock.calls[0] as unknown as [
					string,
					RequestInit,
				];
				expect(url).toBe("https://slack.com/api/users.info?user=U1");
				expect(init.headers).toEqual({ Authorization: "Bearer xoxb-1" });
			},
		);

		it("通常のメンバーと、削除された管理者は管理者ではない", async () => {
			const member = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, slackUser({}));
			expect(await member.isAdmin("slack", "U1")).toBe(false);
			const deleted = setup(
				{ SLACK_BOT_TOKEN: "xoxb-1" },
				slackUser({ is_admin: true, deleted: true }),
			);
			expect(await deleted.isAdmin("slack", "U1")).toBe(false);
		});

		it.each([
			["別の workspace の管理者", { is_admin: true, team_id: "T0OTHER" }],
			[
				"Slack が is_stranger とするオーナー",
				{ is_owner: true, is_stranger: true },
			],
		])("%s（Slack Connect の社外の人）は管理者ではない", async (_, flags) => {
			const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, slackUser(flags));
			expect(await t.isAdmin("slack", "U1")).toBe(false);
		});

		it("API が失敗したり、トークンが無かったりすれば管理者ではないとし、ログに残す", async () => {
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			const failed = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, () =>
				json({ ok: false, error: "ratelimited" }),
			);
			expect(await failed.isAdmin("slack", "U1")).toBe(false);
			const unset = setup({});
			expect(await unset.isAdmin("slack", "U1")).toBe(false);
			expect(unset.fetcher).not.toHaveBeenCalled();
			expect(error).toHaveBeenCalledTimes(2);
		});
	});

	describe("Discord", () => {
		const env = { DISCORD_BOT_TOKEN: "bot-1", DISCORD_GUILD_ID: GUILD };
		const guild = (roles: { id: string; permissions: string }[]) => ({
			id: GUILD,
			owner_id: "900",
			roles: [{ id: GUILD, permissions: SEND_MESSAGES }, ...roles],
		});
		const discord =
			(guildBody: unknown, member: unknown | null) => (url: URL) =>
				url.pathname.includes("/members/")
					? member === null
						? json({ message: "Unknown Member" }, 404)
						: json(member)
					: json(guildBody);

		it("サーバーのオーナーは管理者。ギルドとメンバーを bot トークンで引く", async () => {
			const t = setup(env, discord(guild([]), { roles: [] }));
			expect(await t.isAdmin("discord", "900")).toBe(true);
			const urls = t.fetcher.mock.calls.map(([url]) => String(url)).sort();
			expect(urls).toEqual([
				`https://discord.com/api/v10/guilds/${GUILD}`,
				`https://discord.com/api/v10/guilds/${GUILD}/members/900`,
			]);
		});

		it.each([
			["管理者", ADMINISTRATOR],
			["サーバー管理", MANAGE_GUILD],
		])(
			"%sの権限を与えるロールを持つメンバーは管理者",
			async (_, permission) => {
				const t = setup(
					env,
					discord(guild([{ id: "111", permissions: permission }]), {
						roles: ["111"],
					}),
				);
				expect(await t.isAdmin("discord", "500")).toBe(true);
			},
		);

		it("@everyone に管理の権限があれば、ロールの無いメンバーも管理者", async () => {
			const t = setup(
				env,
				discord(
					{ ...guild([]), roles: [{ id: GUILD, permissions: MANAGE_GUILD }] },
					{ roles: [] },
				),
			);
			expect(await t.isAdmin("discord", "500")).toBe(true);
		});

		it("管理者のロールを持つメンバーは、権限が無くても管理者", async () => {
			const t = setup(
				env,
				discord(guild([{ id: "333", permissions: SEND_MESSAGES }]), {
					roles: ["333"],
				}),
				{ discordAdminRoles: ["222", "333"] },
			);
			expect(await t.isAdmin("discord", "500")).toBe(true);
		});

		it("管理の権限も指定のロールも無いメンバーと、サーバーにいない人は管理者ではない", async () => {
			const member = setup(
				env,
				discord(guild([{ id: "111", permissions: SEND_MESSAGES }]), {
					roles: ["111"],
				}),
				{ discordAdminRoles: ["222"] },
			);
			expect(await member.isAdmin("discord", "500")).toBe(false);
			const stranger = setup(env, discord(guild([]), null));
			expect(await stranger.isAdmin("discord", "500")).toBe(false);
		});

		it("サーバーが分からなければ管理者ではないとし、ログに残す", async () => {
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			const unset = setup({ DISCORD_BOT_TOKEN: "bot-1" });
			expect(await unset.isAdmin("discord", "900")).toBe(false);
			expect(unset.fetcher).not.toHaveBeenCalled();
			const failed = setup(env, () => json({}, 500));
			expect(await failed.isAdmin("discord", "900")).toBe(false);
			expect(error).toHaveBeenCalledTimes(2);
		});
	});

	describe("Teams", () => {
		it("TEAMS_ADMINS に挙がった人だけが管理者で、API は呼ばない", async () => {
			const t = setup({ TEAMS_ADMINS: " 29:1abc , 29:2def " });
			expect(await t.isAdmin("teams", "29:2def")).toBe(true);
			expect(await t.isAdmin("teams", "29:3ghi")).toBe(false);
			expect(await setup({}).isAdmin("teams", "29:1abc")).toBe(false);
			expect(t.fetcher).not.toHaveBeenCalled();
		});
	});
});

describe("rootAdminCheckFor の list", () => {
	it("Slack は users.list をページを辿って読み、削除されていない bot の workspace の人の管理者とオーナーを挙げ、bot は除く", async () => {
		const pages: Record<string, unknown> = {
			"": {
				ok: true,
				members: [
					{ id: "U1", team_id: TEAM, is_admin: true },
					{ id: "U2", team_id: TEAM },
					{ id: "U3", team_id: TEAM, is_owner: true, deleted: true },
					{ id: "B1", team_id: TEAM, is_admin: true, is_bot: true },
					{ id: "U5", team_id: "T0OTHER", is_admin: true },
				],
				response_metadata: { next_cursor: "next" },
			},
			next: {
				ok: true,
				members: [{ id: "U4", team_id: TEAM, is_owner: true }],
				response_metadata: { next_cursor: "" },
			},
		};
		const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, (url) =>
			json(pages[url.searchParams.get("cursor") ?? ""]),
		);
		expect(await t.listed("slack")).toEqual(["U1", "U4"]);
		const urls = t.fetcher.mock.calls.map(([url]) => String(url));
		expect(urls).toEqual([
			"https://slack.com/api/users.list?limit=200",
			"https://slack.com/api/users.list?limit=200&cursor=next",
		]);
	});

	it("Slack の API が失敗すればログに残し、誰も挙げない", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const t = setup({ SLACK_BOT_TOKEN: "xoxb-1" }, () =>
			json({ ok: false, error: "missing_scope" }),
		);
		expect(await t.listed("slack")).toEqual([]);
		expect(error).toHaveBeenCalledOnce();
	});

	describe("Discord", () => {
		const env = { DISCORD_BOT_TOKEN: "bot-1", DISCORD_GUILD_ID: GUILD };
		const guild = {
			id: GUILD,
			owner_id: "900",
			roles: [
				{ id: GUILD, permissions: SEND_MESSAGES },
				{ id: "111", permissions: MANAGE_GUILD },
				{ id: "222", permissions: SEND_MESSAGES },
			],
		};
		const member = (id: string, roles: string[], bot = false) => ({
			user: { id, bot },
			roles,
		});

		it("サーバーのオーナーと、管理の権限か指定のロールを持つメンバーを挙げ、bot は除く", async () => {
			const t = setup(
				env,
				(url) =>
					url.pathname.endsWith("/members")
						? json([
								member("900", []),
								member("500", ["111"]),
								member("501", ["222"]),
								member("502", []),
								member("503", ["111"], true),
							])
						: json(guild),
				{ discordAdminRoles: ["222"] },
			);
			expect(await t.listed("discord")).toEqual(["900", "500", "501"]);
			const urls = t.fetcher.mock.calls.map(([url]) => String(url));
			expect(urls).toContain(
				`https://discord.com/api/v10/guilds/${GUILD}/members?limit=1000&after=0`,
			);
		});

		it("メンバーを一覧できなければログに残し、オーナーだけを挙げる", async () => {
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			const t = setup(env, (url) =>
				url.pathname.endsWith("/members")
					? json({ message: "Missing Access" }, 403)
					: json(guild),
			);
			expect(await t.listed("discord")).toEqual(["900"]);
			expect(error).toHaveBeenCalledOnce();
		});
	});

	it("Teams は TEAMS_ADMINS を挙げる", async () => {
		const t = setup({ TEAMS_ADMINS: "29:1abc, 29:2def" });
		expect(await t.listed("teams")).toEqual(["29:1abc", "29:2def"]);
		expect(t.fetcher).not.toHaveBeenCalled();
	});
});

describe("D1AdminRoster", () => {
	const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
	const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

	it("任命した人を任命した人と時刻とともに返し、解任すると返さない", async () => {
		const roster = new D1AdminRoster({ db: fakeD1().db, now: () => 42 });
		expect(await roster.grant({ user: bob, grantedBy: alice })).toBe(true);
		expect(await roster.find(bob)).toEqual({
			...bob,
			grantedBy: alice,
			createdAt: 42,
		});
		expect(await roster.find(alice)).toBeNull();
		expect(await roster.revoke(bob)).toBe(true);
		expect(await roster.find(bob)).toBeNull();
		expect(await roster.revoke(bob)).toBe(false);
	});

	it("任命済みの人を任命し直しても、最初の任命を変えない", async () => {
		const roster = new D1AdminRoster({ db: fakeD1().db, now: () => 1 });
		await roster.grant({ user: bob, grantedBy: alice });
		const carol: ChatUser = { platform: "slack", userId: "U0CAROL" };
		expect(await roster.grant({ user: bob, grantedBy: carol })).toBe(false);
		expect(await roster.find(bob)).toMatchObject({ grantedBy: alice });
	});

	it("list はそのプラットフォームで任命された人を任命の古い順に返す", async () => {
		let now = 10;
		const roster = new D1AdminRoster({ db: fakeD1().db, now: () => now-- });
		const carol: ChatUser = { platform: "slack", userId: "U0CAROL" };
		const dave: ChatUser = { platform: "discord", userId: "500" };
		await roster.grant({ user: bob, grantedBy: alice });
		await roster.grant({ user: carol, grantedBy: alice });
		await roster.grant({ user: dave, grantedBy: alice });
		expect(await roster.list("slack")).toEqual([carol, bob]);
		expect(await roster.list("discord")).toEqual([dave]);
		expect(await roster.list("teams")).toEqual([]);
	});

	it("同じ ID でもプラットフォームが違えば別の人", async () => {
		const roster = new D1AdminRoster({ db: fakeD1().db });
		await roster.grant({ user: bob, grantedBy: alice });
		expect(await roster.find({ platform: "discord", userId: "U0BOB" })).toBe(
			null,
		);
	});
});

describe("anyAdmin", () => {
	const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
	const roster = (appointed: boolean): AdminRoster => ({
		find: async (user) =>
			appointed ? { ...user, grantedBy: user, createdAt: 0 } : null,
		grant: async () => true,
		revoke: async () => true,
		list: async (platform) =>
			appointed ? [{ platform, userId: "U0BOB" }] : [],
	});

	it("list は任命された管理者、ルートの管理者の順に、重ねずに挙げる", async () => {
		const root = Object.assign(async () => false, {
			list: async (platform: Platform) => [
				{ platform, userId: "U0ROOT" },
				{ platform, userId: "U0BOB" },
			],
		});
		await expect(anyAdmin(root, roster(true)).list?.("slack")).resolves.toEqual(
			[
				{ platform: "slack", userId: "U0BOB" },
				{ platform: "slack", userId: "U0ROOT" },
			],
		);
	});

	it("list は、ルートが挙げられなければ任命された管理者だけを、任命の一覧が読めなければログに残してルートの管理者だけを挙げる", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(
			anyAdmin(async () => false, roster(true)).list?.("slack"),
		).resolves.toEqual([bob]);
		const broken: AdminRoster = {
			...roster(true),
			list: async () => {
				throw new Error("D1 is down");
			},
		};
		const root = Object.assign(async () => false, {
			list: async (platform: Platform) => [{ platform, userId: "U0ROOT" }],
		});
		await expect(anyAdmin(root, broken).list?.("slack")).resolves.toEqual([
			{ platform: "slack", userId: "U0ROOT" },
		]);
		expect(error).toHaveBeenCalledOnce();
	});

	it("任命された人はプラットフォームに聞かずに管理者とする", async () => {
		const root = vi.fn(async () => false);
		expect(await anyAdmin(root, roster(true))(bob)).toBe(true);
		expect(root).not.toHaveBeenCalled();
	});

	it("任命されていなければ、ルートの管理者かどうかで決める", async () => {
		expect(await anyAdmin(async () => true, roster(false))(bob)).toBe(true);
		expect(await anyAdmin(async () => false, roster(false))(bob)).toBe(false);
	});

	it("任命の一覧が読めなければログに残し、ルートの管理者かどうかで決める", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const broken: AdminRoster = {
			...roster(false),
			find: async () => {
				throw new Error("D1 is down");
			},
		};
		expect(await anyAdmin(async () => true, broken)(bob)).toBe(true);
		expect(error).toHaveBeenCalledOnce();
	});
});
