import { describe, expect, it } from "vitest";
import { fakeD1, registerUsersIn } from "../d1.test-helper";
import type { ChannelsConfig, ChatUser } from "../types";
import { NOT_REGISTERED_REASON } from "../users/access";
import { D1UserRegistry } from "../users/registry";
import { bindChannelTo, unbindChannelFrom } from "./binding";
import { channelLocale } from "./locale";
import {
	ConfigChannelResolver,
	parseRepoName,
	repoForChannel,
	validateChannelsConfig,
} from "./resolver";
import { sentryProjectFor } from "./sentry";
import { D1ChannelBindings } from "./store";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const general = { platform: "slack", channelId: "C0GENERAL" } as const;

const bound: ChannelsConfig = {
	channels: [{ platform: "slack", channelId: "C0DEV", repo: "acme/app" }],
};

describe("parseRepoName", () => {
	it("owner/name と github.com の URL を owner/name にする", () => {
		expect(parseRepoName(" acme/my.app_1 ")).toBe("acme/my.app_1");
		expect(parseRepoName("https://github.com/acme/app.git")).toBe("acme/app");
		expect(parseRepoName("github.com/acme/app/")).toBe("acme/app");
	});

	const invalid = ["acme", "acme/", "/app", "a/b/c", "-acme/app", "acme/.."];
	it.each(invalid)("repo として読めない %s は null", (value) => {
		expect(parseRepoName(value)).toBeNull();
	});
});

describe("validateChannelsConfig", () => {
	it("知らないプラットフォーム・形の違う repo・同じチャンネルの重複を挙げて拒む", () => {
		const config = {
			channels: [
				{ platform: "unknown", channelId: "C1", repo: "acme/app" },
				{ platform: "slack", channelId: "C1", repo: "https://github.com/a/b" },
				{ platform: "slack", channelId: "C2", repo: "acme/app" },
				{ platform: "slack", channelId: "C2", repo: "acme/web" },
			],
		};
		expect(() => validateChannelsConfig(config)).toThrow(
			/channels\[0\][\s\S]*channels\[1\][\s\S]*channels\[3\] binds slack:C2/,
		);
		expect(() => validateChannelsConfig({})).toThrow(/"channels" array/);
	});

	it("sentry は org と project の slug が揃っていれば受け、形が違えば拒む", () => {
		const sentry = { org: "acme", project: "app-web" };
		expect(
			validateChannelsConfig({
				channels: [
					{ platform: "slack", channelId: "C1", repo: "acme/app", sentry },
				],
			}),
		).toEqual({
			channels: [
				{ platform: "slack", channelId: "C1", repo: "acme/app", sentry },
			],
		});
		const invalid = [
			{ org: "acme" },
			{ org: "acme", project: "../x" },
			{ org: "Acme", project: "app" },
			"acme/app",
			null,
		];
		for (const value of invalid) {
			expect(() =>
				validateChannelsConfig({
					channels: [
						{
							platform: "slack",
							channelId: "C1",
							repo: "acme/app",
							sentry: value,
						},
					],
				}),
			).toThrow(/channels\[0\]\.sentry must be/);
		}
	});

	it("同じ repo の紐付けが別々の Sentry project を指していれば拒む", () => {
		const config = {
			channels: [
				{
					platform: "slack",
					channelId: "C1",
					repo: "acme/app",
					sentry: { org: "acme", project: "app" },
				},
				{ platform: "slack", channelId: "C2", repo: "acme/app" },
				{
					platform: "slack",
					channelId: "C3",
					repo: "Acme/App",
					sentry: { org: "acme", project: "other" },
				},
			],
		};
		expect(() => validateChannelsConfig(config)).toThrow(
			/^channels\[2\] names Sentry project acme\/other for Acme\/App/,
		);
	});

	it("locale は対応する言語なら受け、そうでなければ拒む", () => {
		const binding = { platform: "slack", channelId: "C1", repo: "acme/app" };
		expect(
			validateChannelsConfig({ channels: [{ ...binding, locale: "en" }] }),
		).toEqual({ channels: [{ ...binding, locale: "en" }] });
		for (const locale of ["fr", "", 1, null]) {
			expect(() =>
				validateChannelsConfig({ channels: [{ ...binding, locale }] }),
			).toThrow(/channels\[0\]\.locale must be one of ja, en/);
		}
	});
});

describe("channelLocale", () => {
	it("紐付けの locale を返し、無い・紐付いていない・対応しない言語なら null", () => {
		const config = {
			channels: [
				{ platform: "slack", channelId: "C1", repo: "acme/app", locale: "en" },
				{ platform: "slack", channelId: "C2", repo: "acme/app" },
				{ platform: "slack", channelId: "C3", repo: "acme/app", locale: "fr" },
			],
		};
		const channel = (channelId: string) =>
			({ platform: "slack", channelId }) as const;
		expect(channelLocale(channel("C1"), config)).toBe("en");
		expect(channelLocale(channel("C2"), config)).toBeNull();
		expect(channelLocale(channel("C3"), config)).toBeNull();
		expect(channelLocale(channel("C4"), config)).toBeNull();
	});
});

describe("sentryProjectFor", () => {
	const config: ChannelsConfig = {
		channels: [
			{ platform: "slack", channelId: "C1", repo: "acme/web" },
			{ platform: "slack", channelId: "C2", repo: "acme/app" },
			{
				platform: "slack",
				channelId: "C3",
				repo: "acme/app",
				sentry: { org: "acme", project: "app" },
			},
		],
	};

	it("repo のどれかの紐付けが指す Sentry project を、大文字小文字を区別せずに返す", () => {
		expect(sentryProjectFor("Acme/App", config)).toEqual({
			org: "acme",
			project: "app",
		});
	});

	it("Sentry project を指す紐付けが無い repo や、紐付いていない repo は null", () => {
		expect(sentryProjectFor("acme/web", config)).toBeNull();
		expect(sentryProjectFor("acme/ops", config)).toBeNull();
	});
});

describe("repoForChannel", () => {
	it("紐付いたチャンネルの repo を返す", () => {
		const resolver = new ConfigChannelResolver(bound);
		expect(
			repoForChannel(resolver, { platform: "slack", channelId: "C0DEV" }, "ja"),
		).toEqual({ ok: true, repo: "acme/app" });
	});

	it("紐付いていなければ、紐付けを頼むよう理由を返す", () => {
		const result = repoForChannel(
			new ConfigChannelResolver(bound),
			general,
			"ja",
		);
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/まだ repo に紐付いていません/);
		expect(!result.ok && result.reason).toMatch(/owner\/name/);
	});

	it("英語のスレッドでは紐付けを頼むよう英語で返す", () => {
		const result = repoForChannel(
			new ConfigChannelResolver(bound),
			general,
			"en",
		);
		expect(result).toEqual({
			ok: false,
			reason: `This channel is not bound to a repo yet. When one of the agent's admins asks "Use owner/name for this channel", I will bind it.`,
		});
	});
});

const dev = { platform: "slack", channelId: "C0DEV" } as const;

/** A D1 with only dev bound to acme/app, alice (`alice-gh`, an admin) and bob (`bob-gh`, not one) registered. */
function setup() {
	const { db, sqlite } = fakeD1();
	sqlite.exec("DELETE FROM channel_bindings");
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: "U0ALICE", githubLogin: "alice-gh" },
		{ platform: "slack", userId: "U0BOB", githubLogin: "bob-gh" },
	]);
	let time = 1_000;
	const bindings = new D1ChannelBindings(db, () => time++);
	sqlite.exec(
		"INSERT INTO channel_bindings (platform, channel_id, repo, bound_at) VALUES ('slack', 'C0DEV', 'acme/app', 0)",
	);
	const admins = async (user: ChatUser) => user.userId === alice.userId;
	const users = new D1UserRegistry({ db });
	const events = () =>
		sqlite
			.prepare(
				"SELECT platform, channel_id, action, repo, previous_repo, actor, at FROM channel_binding_events ORDER BY id",
			)
			.all();
	return {
		deps: { users, admins, bindings },
		sqlite,
		bindings,
		events,
	};
}

describe("D1ChannelBindings", () => {
	it("migration で channels.json の紐付けを引き継いでいる", async () => {
		const { db } = fakeD1();
		const { channels } = await new D1ChannelBindings(db).load();
		expect(channels).toContainEqual({
			platform: "slack",
			channelId: "C0CN77KRAGN",
			repo: "omni-stove/agent",
		});
		expect(channels).toHaveLength(6);
	});

	it("紐付けた順に読み、sentry と locale を付けて返す", async () => {
		const { sqlite, bindings } = setup();
		await bindings.bind({ channel: general, repo: "acme/web", actor: "a" });
		sqlite.exec(
			"UPDATE channel_bindings SET sentry_org = 'acme', sentry_project = 'web', locale = 'en' WHERE channel_id = 'C0GENERAL'",
		);
		expect((await bindings.load()).channels).toEqual([
			{ ...dev, repo: "acme/app" },
			{
				...general,
				repo: "acme/web",
				sentry: { org: "acme", project: "web" },
				locale: "en",
			},
		]);
	});

	it("付け替えると locale は残し、前の repo の sentry は外す", async () => {
		const { sqlite, bindings } = setup();
		sqlite.exec(
			"UPDATE channel_bindings SET sentry_org = 'acme', sentry_project = 'app', locale = 'en'",
		);
		await expect(
			bindings.bind({ channel: dev, repo: "acme/web", actor: "a" }),
		).resolves.toBe("acme/app");
		expect((await bindings.load()).channels).toEqual([
			{ ...dev, repo: "acme/web", locale: "en" },
		]);
	});

	it("紐付いていないチャンネルを外しても何も変えず、記録もしない", async () => {
		const { bindings, events } = setup();
		await expect(
			bindings.unbind({ channel: general, actor: "a" }),
		).resolves.toBeNull();
		expect(events()).toEqual([]);
	});

	it("壊れた紐付けがあれば読むときに失敗する", async () => {
		const { sqlite, bindings } = setup();
		sqlite.exec("UPDATE channel_bindings SET platform = 'irc'");
		await expect(bindings.load()).rejects.toThrow(/channels\[0\]/);
	});
});

describe("bindChannelTo", () => {
	it("管理者が頼めばその場で紐付け、誰がいつ紐付けたかを残す", async () => {
		const { deps, bindings, events } = setup();
		const result = await bindChannelTo(
			deps,
			{ actor: alice, channel: general, repo: "https://github.com/acme/web" },
			"ja",
		);
		expect(result).toEqual({ ok: true, repo: "acme/web", previous: null });
		expect((await bindings.load()).channels).toContainEqual({
			...general,
			repo: "acme/web",
		});
		expect(events()).toEqual([
			{
				platform: "slack",
				channel_id: "C0GENERAL",
				action: "bind",
				repo: "acme/web",
				previous_repo: null,
				actor: "alice-gh",
				at: 1_000,
			},
		]);
	});

	it("付け替えると前の repo を返す", async () => {
		const { deps } = setup();
		const result = await bindChannelTo(
			deps,
			{ actor: alice, channel: dev, repo: "acme/web" },
			"ja",
		);
		expect(result).toEqual({
			ok: true,
			repo: "acme/web",
			previous: "acme/app",
		});
	});

	it("管理者でない人や未登録の人の依頼は断り、紐付けを変えない", async () => {
		const { deps, bindings, events } = setup();
		const stranger: ChatUser = { platform: "slack", userId: "U0MALLORY" };
		const notAdmin = await bindChannelTo(
			deps,
			{ actor: bob, channel: general, repo: "acme/web" },
			"ja",
		);
		expect(!notAdmin.ok && notAdmin.reason).toMatch(/管理者/);
		const unregistered = await bindChannelTo(
			deps,
			{ actor: stranger, channel: general, repo: "acme/web" },
			"ja",
		);
		expect(unregistered).toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
		expect((await bindings.load()).channels).toEqual([
			{ ...dev, repo: "acme/app" },
		]);
		expect(events()).toEqual([]);
	});

	it("repo として読めなければ、入力の書き方の誤りとして断る", async () => {
		const { deps } = setup();
		const result = await bindChannelTo(
			deps,
			{ actor: alice, channel: general, repo: "acme" },
			"ja",
		);
		expect(result).toEqual({
			ok: false,
			reason:
				'"acme" は repo として読めませんでした。owner/name の形で指定してください',
			input: true,
		});
	});

	it("既に同じ repo に紐付いていれば何もしない", async () => {
		const { deps, events } = setup();
		const result = await bindChannelTo(
			deps,
			{ actor: alice, channel: dev, repo: "acme/app" },
			"ja",
		);
		expect(result).toEqual({
			ok: false,
			reason: "このチャンネルは既に acme/app に紐付いています",
		});
		expect(events()).toEqual([]);
	});

	it("英語のスレッドでは断る理由を英語で返す", async () => {
		const { deps } = setup();
		const result = await bindChannelTo(
			deps,
			{ actor: alice, channel: dev, repo: "acme/app" },
			"en",
		);
		expect(result).toEqual({
			ok: false,
			reason: "This channel is already bound to acme/app.",
		});
	});
});

describe("unbindChannelFrom", () => {
	it("管理者が頼めばその場で外し、記録を残す", async () => {
		const { deps, bindings, events } = setup();
		const result = await unbindChannelFrom(
			deps,
			{ actor: alice, channel: dev },
			"ja",
		);
		expect(result).toEqual({ ok: true, previous: "acme/app" });
		expect((await bindings.load()).channels).toEqual([]);
		expect(events()).toMatchObject([
			{
				channel_id: "C0DEV",
				action: "unbind",
				repo: null,
				previous_repo: "acme/app",
				actor: "alice-gh",
			},
		]);
	});

	it("管理者でない人の依頼は断り、紐付けを残す", async () => {
		const { deps, bindings } = setup();
		const result = await unbindChannelFrom(
			deps,
			{ actor: bob, channel: dev },
			"ja",
		);
		expect(!result.ok && result.reason).toMatch(/管理者/);
		expect((await bindings.load()).channels).toHaveLength(1);
	});

	it("紐付いていないチャンネルは断る", async () => {
		const { deps } = setup();
		await expect(
			unbindChannelFrom(deps, { actor: alice, channel: general }, "ja"),
		).resolves.toEqual({
			ok: false,
			reason:
				"このチャンネルはどの repo にも紐付いていないので、外す紐付けがありません",
		});
		await expect(
			unbindChannelFrom(deps, { actor: alice, channel: general }, "en"),
		).resolves.toEqual({
			ok: false,
			reason:
				"This channel is not bound to any repo, so there is no binding to remove.",
		});
	});
});
