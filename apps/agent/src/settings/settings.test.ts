import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolError } from "../conversation/errors";
import { postedRejection } from "../conversation/posted-error.test-helper";
import { accessTool } from "../conversation/tools/access";
import { setDisabledToolsTool } from "../conversation/tools/settings";
import { fakeD1, registerUsersIn } from "../d1.test-helper";
import type { Locale } from "../i18n/locale";
import type { ChatUser, ToolContext } from "../types";
import { type AdminCheck, D1AdminRoster } from "../users/admins";
import { D1UserRegistry } from "../users/registry";
import { toolSettingsView } from "./change";
import { settingsWords } from "./messages";
import { D1SettingsStore, DEFAULT_ACCESS, disabledGroupsFor } from "./store";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const mallory: ChatUser = { platform: "slack", userId: "U0MALLORY" };
const dave: ChatUser = { platform: "discord", userId: "300" };
const terry: ChatUser = { platform: "teams", userId: "29:terry" };
const channel = { platform: "slack", channelId: "C0DEV" } as const;
const other = { platform: "slack", channelId: "C0OTHER" } as const;

afterEach(() => {
	vi.restoreAllMocks();
});

/**
 * Settings over a fresh D1 where alice (a root admin), bob (an appointed admin), dave (a Discord root admin) and
 * terry (a Teams root admin) are registered; mallory is not.
 */
function setup() {
	const { db, sqlite } = fakeD1();
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: "U0ALICE", githubLogin: "alice-gh" },
		{ platform: "slack", userId: "U0BOB", githubLogin: "bob-gh" },
		{ platform: "discord", userId: "300", githubLogin: "dave-gh" },
		{ platform: "teams", userId: "29:terry", githubLogin: "terry-gh" },
	]);
	const users = new D1UserRegistry({ db });
	const settings = new D1SettingsStore(db, () => 1000);
	const root: AdminCheck = async (user) => user.userId !== bob.userId;
	const admins: AdminCheck = async () => true;
	const context = (user: ChatUser, locale: Locale = "ja") =>
		({ user, locale, timeZone: "Asia/Tokyo" }) as unknown as ToolContext;
	const access = () =>
		accessTool({
			users,
			admins,
			root,
			roster: new D1AdminRoster({ db }),
			settings,
		});
	return { sqlite, settings, users, root, admins, context, access };
}

describe("D1SettingsStore", () => {
	it("何も設定していなければ既定のアクセスと、止めるツール無しを返す", async () => {
		const { settings } = setup();
		await expect(settings.access()).resolves.toEqual(DEFAULT_ACCESS);
		await expect(settings.disabledTools()).resolves.toEqual({});
		await expect(settings.channelDisabledTools(channel)).resolves.toBeNull();
	});

	it("アクセスの設定は指定したものだけ変え、変えた人と時刻を残す", async () => {
		const { settings, sqlite } = setup();
		await settings.setAccess({ discordAllowedRoles: ["1"] }, "alice-gh");
		await expect(
			settings.setAccess({ slackAllowGuests: true }, "dave-gh"),
		).resolves.toEqual({
			slackAllowGuests: true,
			discordAllowedRoles: ["1"],
			discordAdminRoles: [],
		});
		expect(
			sqlite
				.prepare(
					"SELECT key, updated_by, updated_at FROM deployment_settings ORDER BY key",
				)
				.all(),
		).toEqual([
			{
				key: "discord_allowed_roles",
				updated_by: "alice-gh",
				updated_at: 1000,
			},
			{ key: "slack_allow_guests", updated_by: "dave-gh", updated_at: 1000 },
		]);
	});

	it("全体とプラットフォームの止めるツールは、別々に変えても両方残る", async () => {
		const { settings } = setup();
		await settings.setDisabledTools("everywhere", ["images"], "alice-gh");
		await settings.setDisabledTools(
			"discord",
			["bookings", "bookings"],
			"alice-gh",
		);
		await expect(settings.disabledTools()).resolves.toEqual({
			everywhere: ["images"],
			discord: ["bookings"],
		});
	});

	it("チャンネルの設定は空でも持て、null で消える。ほかのチャンネルには影響しない", async () => {
		const { settings } = setup();
		await settings.setChannelDisabledTools(channel, [], "alice-gh");
		await settings.setChannelDisabledTools(other, ["web"], "alice-gh");
		await expect(settings.channelDisabledTools(channel)).resolves.toEqual([]);
		await settings.setChannelDisabledTools(channel, null, "alice-gh");
		await expect(settings.channelDisabledTools(channel)).resolves.toBeNull();
		await expect(settings.channelDisabledTools(other)).resolves.toEqual([
			"web",
		]);
	});

	it("今は無いグループやプラットフォームはログに残して読み飛ばす", async () => {
		const { settings, sqlite } = setup();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		sqlite
			.prepare(
				"INSERT INTO deployment_settings (key, value, updated_by, updated_at) VALUES ('disabled_tools', ?, 'x', 0)",
			)
			.run(JSON.stringify({ everywhere: ["images", "faxes"], line: ["web"] }));
		await expect(settings.disabledTools()).resolves.toEqual({
			everywhere: ["images"],
		});
		expect(warn).toHaveBeenCalledTimes(2);
	});

	it("形の違う値は投げる", async () => {
		const { settings, sqlite } = setup();
		sqlite
			.prepare(
				"INSERT INTO deployment_settings (key, value, updated_by, updated_at) VALUES ('slack_allow_guests', '\"yes\"', 'x', 0)",
			)
			.run();
		await expect(settings.access()).rejects.toThrow(/slack_allow_guests/);
	});
});

describe("disabledGroupsFor", () => {
	const deployment = { everywhere: ["images"], discord: ["bookings"] } as const;

	it("チャンネルの設定が無ければ、全体とそのプラットフォームの分を合わせる", () => {
		expect(disabledGroupsFor(deployment, null, "discord")).toEqual(
			new Set(["images", "bookings"]),
		);
		expect(disabledGroupsFor(deployment, null, "slack")).toEqual(
			new Set(["images"]),
		);
		expect(disabledGroupsFor(deployment, null, null)).toEqual(
			new Set(["images"]),
		);
	});

	it("チャンネルの設定があれば、それだけを使う", () => {
		expect(disabledGroupsFor(deployment, ["web"], "discord")).toEqual(
			new Set(["web"]),
		);
		expect(disabledGroupsFor(deployment, [], "discord")).toEqual(new Set());
	});
});

describe("access の set_rules", () => {
	it("Slack のルート管理者がゲストを許し、反映までの時間とともに今の設定を返す", async () => {
		const { settings, access, context } = setup();
		await expect(
			access().run(
				{ operation: "set_rules", allow_guests: true },
				context(alice),
			),
		).resolves.toEqual({
			reply:
				"Slack のアクセスの設定を変えました（反映まで最大5分かかります）\n- ゲスト: 使える",
		});
		await expect(settings.access()).resolves.toMatchObject({
			slackAllowGuests: true,
		});
	});

	it("Discord ではロールのメンションも ID として読み、重なりを除く", async () => {
		const { settings, access, context } = setup();
		const { reply } = await access().run(
			{
				operation: "set_rules",
				allowed_roles: ["<@&111>", "111", " 222 "],
				admin_roles: [],
			},
			context(dave),
		);
		expect(reply).toContain("- 使えるロール: `111`, `222`");
		expect(reply).toContain("- 管理者のロール: 指定なし");
		await expect(settings.access()).resolves.toEqual({
			slackAllowGuests: false,
			discordAllowedRoles: ["111", "222"],
			discordAdminRoles: [],
		});
	});

	it.each<[string, ChatUser, Record<string, unknown>, RegExp, boolean]>([
		[
			"任命された管理者",
			bob,
			{ allow_guests: true },
			/ワークスペースの管理者か/,
			true,
		],
		["未登録の人", mallory, { allow_guests: true }, /GitHub との連携/, true],
		[
			"Slack でロールを指定",
			alice,
			{ admin_roles: ["1"] },
			/admin_roles は Slack では/,
			false,
		],
		[
			"Discord でゲストを指定",
			dave,
			{ allow_guests: true },
			/allow_guests は Discord では/,
			false,
		],
		[
			"ロールでないもの",
			dave,
			{ admin_roles: ["@運営"] },
			/"@運営" は Discord のロール ID/,
			false,
		],
		["何も指定しない", alice, {}, /変える設定が指定されていません/, false],
		["Teams", terry, { allow_guests: true }, /Teams には/, true],
	])("%sは断り、何も変えない", async (_, user, input, reason, posted) => {
		const { settings, access, context } = setup();
		const run = access().run(
			{ ...input, operation: "set_rules" } as never,
			context(user),
		);
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(run).rejects.toThrow(reason);
		const asIs = await postedRejection(run);
		if (posted) {
			expect(asIs).toMatch(reason);
		} else {
			expect(asIs).toBeNull();
		}
		await expect(settings.access()).resolves.toEqual(DEFAULT_ACCESS);
	});
});

describe("set_disabled_tools", () => {
	function tools() {
		const t = setup();
		const deps = { users: t.users, admins: t.admins, settings: t.settings };
		return {
			...t,
			set: setDisabledToolsTool({ ...deps, channel }),
		};
	}

	it("全体とプラットフォームの設定を変え、このチャンネルで今止まっているものを返す", async () => {
		const { set, settings, context } = tools();
		await set.run(
			{ scope: "everywhere", turn_off: ["images"] },
			context(alice),
		);
		const { reply } = await set.run(
			{ scope: "platform", turn_off: ["web", "bookings"] },
			context(alice),
		);
		expect(reply).toBe(
			[
				"Slackで止めるツールを変えました",
				"- 全体で止めているもの: images（画像）",
				"- Slack だけで止めているもの: web（Web 検索）、bookings（飲食店の予約）",
				"- このチャンネル: 全体の設定に従う",
				"- このチャンネルで今止まっているもの: images（画像）、web（Web 検索）、bookings（飲食店の予約）",
			].join("\n"),
		);
		await set.run({ scope: "platform", turn_on: ["web"] }, context(alice));
		await expect(settings.disabledTools()).resolves.toEqual({
			everywhere: ["images"],
			slack: ["bookings"],
		});
	});

	it("チャンネルの設定は今止まっているものから始め、全体の設定に戻せる", async () => {
		const { set, settings, context } = tools();
		await settings.setDisabledTools("everywhere", ["images"], "alice-gh");
		await set.run(
			{ scope: "channel", turn_on: ["images"], turn_off: ["hotels"] },
			context(alice),
		);
		await expect(settings.channelDisabledTools(channel)).resolves.toEqual([
			"hotels",
		]);
		await expect(settings.channelDisabledTools(other)).resolves.toBeNull();
		const { reply } = await set.run(
			{ scope: "channel", follow_deployment: true },
			context(alice, "en"),
		);
		expect(reply).toContain(
			"This channel follows the deployment's settings again.",
		);
		expect(reply).toContain("- Off in this channel now: images (images)");
		await expect(settings.channelDisabledTools(channel)).resolves.toBeNull();
	});

	it.each<[string, Record<string, unknown>, RegExp]>([
		[
			"無いグループ",
			{ scope: "everywhere", turn_off: ["faxes"] },
			/"faxes" はツールのグループではありません/,
		],
		[
			"止めると同時に使える",
			{ scope: "everywhere", turn_off: ["web"], turn_on: ["web"] },
			/同時に/,
		],
		["グループ無し", { scope: "everywhere" }, /変える設定が指定されていません/],
		[
			"チャンネル以外を全体に戻す",
			{ scope: "platform", follow_deployment: true },
			/チャンネルの設定だけ/,
		],
		[
			"戻すときにグループも",
			{ scope: "channel", follow_deployment: true, turn_off: ["web"] },
			/一緒に指定できません/,
		],
	])("%sは断り、理由はモデルに返す", async (_, input, reason) => {
		const { set, settings, context } = tools();
		const run = set.run(input as never, context(alice));
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(run).rejects.toThrow(reason);
		await expect(postedRejection(run)).resolves.toBeNull();
		await expect(settings.disabledTools()).resolves.toEqual({});
	});

	it("もう全体の設定に従っているチャンネルは、理由をそのまま投稿して断る", async () => {
		const { set, context } = tools();
		const run = set.run(
			{ scope: "channel", follow_deployment: true },
			context(alice),
		);
		await expect(postedRejection(run)).resolves.toBe(
			settingsWords("ja").alreadyFollowing,
		);
	});

	it("管理者でない人は変えられないが、設定を見ることはできる", async () => {
		const t = setup();
		const set = setDisabledToolsTool({
			users: t.users,
			admins: async () => false,
			settings: t.settings,
			channel,
		});
		const run = set.run(
			{ scope: "everywhere", turn_off: ["web"] },
			t.context(bob),
		);
		await expect(run).rejects.toThrow(/管理者/);
		await expect(postedRejection(run)).resolves.toMatch(/管理者/);
		const reply = settingsWords("ja").shown(
			await toolSettingsView(t.settings, channel),
			await t.settings.access(),
		);
		expect(reply).toBe(
			[
				"ツールの設定",
				"- 全体で止めているもの: なし",
				"- Slack だけで止めているもの: なし",
				"- このチャンネル: 全体の設定に従う",
				"- このチャンネルで今止まっているもの: なし",
				"Slack のアクセスの設定",
				"- ゲスト: 使えない",
			].join("\n"),
		);
	});
});
