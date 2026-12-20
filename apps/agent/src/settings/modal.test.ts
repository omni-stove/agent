import { describe, expect, it } from "vitest";
import { userSettingsTool } from "../conversation/tools/user-settings";
import { fakeD1, registerUsersIn } from "../d1.test-helper";
import type { ChatUser, ToolContext } from "../types";
import { D1UserRegistry } from "../users/registry";
import {
	applyConfig,
	type ConfigDeps,
	configModal,
	configView,
	parseConfigMetadata,
} from "./modal";
import { D1SettingsStore } from "./store";
import { D1UserSettingsStore } from "./user-settings";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const channel = { platform: "slack", channelId: "C0DEV" } as const;
const NOW = Date.parse("2026-12-10T08:30+09:00");

/** Settings where alice is a root admin and bob is no admin; both are registered. */
function setup() {
	const { db, sqlite } = fakeD1();
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: "U0ALICE", githubLogin: "alice-gh" },
		{ platform: "slack", userId: "U0BOB", githubLogin: "bob-gh" },
	]);
	const isAlice = async (user: ChatUser) => user.userId === alice.userId;
	const deps = {
		users: new D1UserRegistry({ db }),
		admins: isAlice,
		root: isAlice,
		settings: new D1SettingsStore(db),
		userSettings: new D1UserSettingsStore(db),
	} satisfies ConfigDeps;
	const open = async (user: ChatUser) =>
		configModal(
			await configView(deps, user, channel),
			{ channelId: "slack:C0DEV", locale: "ja", receipt: {} },
			NOW,
		);
	const submit = async (user: ChatUser, values: Record<string, string>) => {
		const shown = parseConfigMetadata((await open(user)).privateMetadata);
		if (shown === null) {
			throw new Error("the metadata does not parse");
		}
		return applyConfig(deps, { user, channel, values, shown, now: NOW });
	};
	return { deps, open, submit };
}

describe("configModal", () => {
	it("管理者でなければ、自分のタイムゾーンだけを出す", async () => {
		const { open } = setup();
		const ids = async (user: ChatUser) =>
			(await open(user)).children.map((child) =>
				"id" in child ? child.id : null,
			);
		expect(await ids(bob)).toEqual(["time_zone", "other_time_zone"]);
		expect(await ids(alice)).toEqual([
			"time_zone",
			"other_time_zone",
			"tools",
			"guests",
		]);
	});

	it("一覧に無いタイムゾーンを選んでいても、今の値が選ばれている", async () => {
		const { deps, open } = setup();
		await deps.userSettings.setTimeZone(bob, "Africa/Cairo");
		const [zones] = (await open(bob)).children;
		expect(zones).toMatchObject({
			initialOption: "Africa/Cairo",
			options: expect.arrayContaining([
				expect.objectContaining({ value: "Africa/Cairo" }),
			]),
		});
	});

	it("どの選択肢も、Slack の上限の 75 文字と 100 個に収まる", async () => {
		const { open } = setup();
		for (const child of (await open(alice)).children) {
			if (child.type === "select") {
				expect(child.options.length).toBeLessThanOrEqual(100);
				for (const { label } of child.options) {
					expect(label.length).toBeLessThanOrEqual(75);
				}
			}
		}
	});
});

describe("applyConfig", () => {
	it("入力したタイムゾーンを、選んだものより優先する", async () => {
		const { deps, submit } = setup();
		expect(
			await submit(bob, {
				time_zone: "Asia/Seoul",
				other_time_zone: "america/denver",
			}),
		).toMatchObject({
			ok: true,
			reply: expect.stringContaining("America/Denver（今は 16:30）"),
		});
		expect(await deps.userSettings.timeZone(bob)).toBe("America/Denver");
		expect(await deps.userSettings.timeZone(alice)).toBe("Asia/Tokyo");
	});

	it("管理者は、チャンネルのツールとゲストを変えられる", async () => {
		const { deps, submit } = setup();
		expect(
			await submit(alice, {
				time_zone: "Asia/Tokyo",
				tools: "off:images",
				guests: "allowed",
			}),
		).toMatchObject({ ok: true });
		expect(await deps.settings.channelDisabledTools(channel)).toEqual([
			"images",
		]);
		expect((await deps.settings.access()).slackAllowGuests).toBe(true);
		await submit(alice, { tools: "follow" });
		expect(await deps.settings.channelDisabledTools(channel)).toBeNull();
	});

	it("管理者でない人が送ったツールの変更は断り、ゲストの変更は読まない", async () => {
		const { deps, submit } = setup();
		expect(await submit(bob, { tools: "off:images" })).toMatchObject({
			ok: false,
			field: "tools",
		});
		expect(await submit(bob, { guests: "allowed" })).toEqual({
			ok: true,
			reply: "設定は変わっていません",
		});
		expect((await deps.settings.access()).slackAllowGuests).toBe(false);
	});

	it("ツールの変更を断ったときは、一緒に送ったタイムゾーンも変えない", async () => {
		const { deps, submit } = setup();
		expect(
			await submit(bob, { time_zone: "Asia/Seoul", tools: "off:images" }),
		).toMatchObject({ ok: false, field: "tools" });
		expect(await deps.userSettings.timeZone(bob)).toBe("Asia/Tokyo");
	});

	it("タイムゾーンの変更は、ツールの変更より先に返す", async () => {
		const { submit } = setup();
		const result = await submit(alice, {
			time_zone: "Asia/Seoul",
			tools: "off:images",
		});
		expect(result).toMatchObject({ ok: true });
		const lines = (result.ok ? result.reply : "").split("\n\n");
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain("Asia/Seoul");
	});
});

describe("user_settings", () => {
	it("タイムゾーンを変え、今の時刻と一緒に返す", async () => {
		const { deps } = setup();
		const tool = userSettingsTool({ ...deps, now: () => NOW });
		const context = {
			user: bob,
			locale: "ja",
			timeZone: "Asia/Tokyo",
		} as ToolContext;
		await expect(
			tool.run({ operation: "set", time_zone: "America/New_York" }, context),
		).resolves.toMatchObject({
			reply: expect.stringContaining("America/New_York（今は 18:30）"),
		});
		expect(await deps.userSettings.timeZone(bob)).toBe("America/New_York");
		await expect(
			tool.run({ operation: "set", time_zone: "EST" }, context),
		).rejects.toThrow("EST");
		await expect(
			tool.run({ operation: "show" }, context),
		).resolves.toMatchObject({ time_zone: "Asia/Tokyo" });
	});
});
