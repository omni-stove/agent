import { describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser, Env, Platform, UserRegistry } from "../types";
import {
	checkRegistered,
	NOT_FOUND_REASON,
	NOT_REGISTERED_REASON,
	registerUser,
	unregisterUser,
} from "./access";
import {
	D1UserRegistry,
	isPlatformId,
	mentionedUserId,
	parseGitHubLogin,
	parseInitialUsers,
	userRegistryFor,
} from "./registry";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const carol: ChatUser = { platform: "slack", userId: "U0CAROL" };

function setup(initialUsers = "slack:U0ALICE=alice-gh") {
	const { db, sqlite } = fakeD1();
	let time = 1_000;
	const users = new D1UserRegistry({
		db,
		initialUsers: parseInitialUsers(initialUsers),
		now: () => time++,
	});
	const count = () =>
		Number(sqlite.prepare("SELECT count(*) AS n FROM user_links").get()?.n);
	return { db, sqlite, users, count };
}

describe("parseInitialUsers", () => {
	it("カンマ区切りの platform:userId=login を読み、前後の空白と @ を許す", () => {
		expect(
			parseInitialUsers(" slack:U012AB3CD=octocat , slack:U045=@hu-bot,"),
		).toEqual([
			{ platform: "slack", userId: "U012AB3CD", githubLogin: "octocat" },
			{ platform: "slack", userId: "U045", githubLogin: "hu-bot" },
		]);
		expect(parseInitialUsers("")).toEqual([]);
	});

	const invalid = [
		"U012AB3CD=octocat",
		"slack:U012AB3CD",
		"unknown:U012AB3CD=octocat",
		"slack:U01 2=octocat",
		"slack:U012AB3CD=-octocat",
		"slack:U012AB3CD=octo--cat",
		"slack:U1=a:b",
	];
	it.each(invalid)("形の違う %s は、その項目を挙げて拒む", (entry) => {
		expect(() => parseInitialUsers(`slack:U9=ok,${entry}`)).toThrow(
			JSON.stringify(entry),
		);
	});

	it("最初のコロンで platform と userId を分け、userId のコロンは残す", () => {
		expect(
			parseInitialUsers(
				"teams:29:1abc-DEF=octocat,discord:1700000000000000000=hubot",
			),
		).toEqual([
			{ platform: "teams", userId: "29:1abc-DEF", githubLogin: "octocat" },
			{
				platform: "discord",
				userId: "1700000000000000000",
				githubLogin: "hubot",
			},
		]);
	});

	it("コロンを含む ID でも、表に無いプラットフォームなら拒む", () => {
		expect(() => parseInitialUsers("unknown:29:1abc-DEF=octocat")).toThrow(
			JSON.stringify("unknown:29:1abc-DEF=octocat"),
		);
	});

	it("同じユーザーを2回挙げたら拒む", () => {
		expect(() => parseInitialUsers("slack:U1=a,slack:U1=b")).toThrow(
			/slack:U1 more than once/,
		);
	});

	it("D1 の1文で入れられる数を超えたら拒む", () => {
		const entries = (n: number) =>
			Array.from({ length: n }, (_, i) => `slack:U${i}=user${i}`).join(",");
		expect(parseInitialUsers(entries(33))).toHaveLength(33);
		expect(() => parseInitialUsers(entries(34))).toThrow(/at most 33/);
	});
});

describe("isPlatformId", () => {
	it("Teams のチャンネル ID・ユーザー ID のようにコロンを含む ID を許す", () => {
		expect(isPlatformId("19:abc123@thread.tacv2")).toBe(true);
		expect(isPlatformId("29:1abc-DEF")).toBe(true);
		expect(isPlatformId("U012AB3CD")).toBe(true);
	});

	it("INITIAL_USERS を区切る = と , や空白を含む ID は拒む", () => {
		for (const bad of ["", "U1=a", "U1,U2", "U 1"]) {
			expect(isPlatformId(bad)).toBe(false);
		}
	});
});

describe("mentionedUserId", () => {
	it("プラットフォームのメンションの書き方から ID を取り出し、それ以外は @ を外して返す", () => {
		expect(mentionedUserId("slack", " <@U0TARO|taro> ")).toBe("U0TARO");
		expect(mentionedUserId("slack", "@U0TARO")).toBe("U0TARO");
		expect(mentionedUserId("slack", "U0TARO")).toBe("U0TARO");
		expect(mentionedUserId("slack", 42)).toBe("");
	});

	it("Teams と Discord のメンションの書き方からも ID を取り出す", () => {
		expect(mentionedUserId("teams", "@29:1abc-DEF")).toBe("29:1abc-DEF");
		expect(mentionedUserId("discord", "<@!1700000000000000000>")).toBe(
			"1700000000000000000",
		);
	});

	it("表に無いプラットフォームでは、メンションとして読まずに返す", () => {
		expect(mentionedUserId("unknown" as Platform, "<@U0TARO>")).toBe(
			"<@U0TARO>",
		);
	});
});

describe("parseGitHubLogin", () => {
	it("GitHub の login の規則に従う", () => {
		expect(parseGitHubLogin(" @Octo-Cat ")).toBe("Octo-Cat");
		expect(parseGitHubLogin("a".repeat(39))).toBe("a".repeat(39));
		for (const bad of ["", "a".repeat(40), "octo_cat", "cat-", "a b"]) {
			expect(parseGitHubLogin(bad)).toBeNull();
		}
	});
});

describe("D1UserRegistry", () => {
	it("誰も登録されていなければ、最初の操作の前に INITIAL_USERS の人を登録者なしで入れる", async () => {
		const { users } = setup("slack:U0ALICE=alice-gh,slack:U0BOB=bob-gh");
		await expect(users.find(alice)).resolves.toEqual({
			...alice,
			githubLogin: "alice-gh",
			registeredBy: null,
			createdAt: 1_000,
		});
		await expect(users.find(bob)).resolves.toMatchObject({
			githubLogin: "bob-gh",
		});
	});

	it("既に誰かが登録されていれば INITIAL_USERS は入れない", async () => {
		const { db, sqlite } = fakeD1();
		sqlite.exec(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', 'U0CAROL', 'carol-gh', 0)",
		);
		const users = new D1UserRegistry({
			db,
			initialUsers: parseInitialUsers("slack:U0ALICE=alice-gh"),
		});
		await expect(users.find(alice)).resolves.toBeNull();
		await expect(users.find(carol)).resolves.not.toBeNull();
	});

	it("INITIAL_USERS を入れるのはインスタンスごとに1回だけ", async () => {
		const { users, sqlite } = setup();
		await users.find(alice);
		sqlite.exec("DELETE FROM user_links");
		await expect(users.find(alice)).resolves.toBeNull();
	});

	it("登録者と登録日時を残し、login を変えても最初の登録者と日時は変えない", async () => {
		const { users } = setup();
		const registered = await users.register({
			user: bob,
			githubLogin: "bob-gh",
			registeredBy: alice,
		});
		expect(registered).toEqual({
			...bob,
			githubLogin: "bob-gh",
			registeredBy: alice,
			createdAt: 1_001,
		});
		await users.register({ user: carol, githubLogin: "c", registeredBy: bob });
		const changed = await users.register({
			user: bob,
			githubLogin: "bob-new",
			registeredBy: carol,
		});
		expect(changed).toEqual({ ...registered, githubLogin: "bob-new" });
	});

	it("登録されていない人を登録者にした書き込みは拒み、何も残さない", async () => {
		const { users, count } = setup();
		await expect(
			users.register({ user: carol, githubLogin: "c", registeredBy: bob }),
		).rejects.toThrow(/slack:U0BOB is not registered/);
		expect(count()).toBe(1);
	});

	it("登録を解除し、登録されていなければ false を返す", async () => {
		const { users } = setup();
		await users.register({ user: bob, githubLogin: "b", registeredBy: alice });
		const input = { user: bob, unregisteredBy: alice };
		await expect(users.unregister(input)).resolves.toBe(true);
		await expect(users.unregister(input)).resolves.toBe(false);
		await expect(users.find(bob)).resolves.toBeNull();
	});

	it("解除する人が登録されていないか本人なら解除せず、最後の1人は残る", async () => {
		const { users, count } = setup();
		await expect(
			users.unregister({ user: alice, unregisteredBy: bob }),
		).resolves.toBe(false);
		await expect(
			users.unregister({ user: alice, unregisteredBy: alice }),
		).resolves.toBe(false);
		expect(count()).toBe(1);
	});

	it("GitHub の login から、その platform の登録済みユーザーを大文字小文字を区別せずに引く", async () => {
		const { users, sqlite } = setup();
		await users.register({
			user: bob,
			githubLogin: "Bob-GH",
			registeredBy: alice,
		});
		await users.register({
			user: carol,
			githubLogin: "bob-gh",
			registeredBy: alice,
		});
		sqlite.exec(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('other', 'U0BOB', 'alice-gh', 0)",
		);
		const found = await users.findByGitHubLogins({
			platform: "slack",
			githubLogins: ["ALICE-gh", "bob-gh", "alice-gh", "nobody"],
		});
		expect(found.map((user) => [user.userId, user.githubLogin]).sort()).toEqual(
			[
				["U0ALICE", "alice-gh"],
				["U0BOB", "Bob-GH"],
				["U0CAROL", "bob-gh"],
			],
		);
		await expect(
			users.findByGitHubLogins({ platform: "slack", githubLogins: [] }),
		).resolves.toEqual([]);
	});

	it("1文で引ける数を超える login も分けて引く", async () => {
		const { users } = setup();
		const logins = Array.from({ length: 150 }, (_, index) => `user-${index}`);
		const found = await users.findByGitHubLogins({
			platform: "slack",
			githubLogins: [...logins, "alice-gh"],
		});
		expect(found.map((user) => user.userId)).toEqual(["U0ALICE"]);
	});

	it("ユーザー ID はプラットフォームの中でだけ区別する", async () => {
		const { users } = setup();
		const other = { platform: "teams", userId: alice.userId } as never;
		await expect(users.find(other)).resolves.toBeNull();
	});
});

describe("userRegistryFor", () => {
	it("同じ DB と INITIAL_USERS には同じインスタンスを返し、壊れた INITIAL_USERS は使う前に拒む", () => {
		const { db } = fakeD1();
		const env = { DB: db, INITIAL_USERS: "slack:U1=a" } as Env;
		expect(userRegistryFor(env)).toBe(userRegistryFor({ ...env }));
		expect(() => userRegistryFor({ ...env, INITIAL_USERS: "U1=a" })).toThrow(
			/INITIAL_USERS entry/,
		);
	});
});

describe("登録の可否", () => {
	it("INITIAL_USERS の人は別の人を登録でき、登録された人も依頼や登録ができる", async () => {
		const { users } = setup();
		await expect(checkRegistered(users, alice)).resolves.toMatchObject({
			ok: true,
			user: { githubLogin: "alice-gh" },
		});
		await expect(
			registerUser(users, { actor: alice, user: bob, githubLogin: "@bob-gh" }),
		).resolves.toMatchObject({
			ok: true,
			user: { ...bob, githubLogin: "bob-gh", registeredBy: alice },
			previousLogin: null,
		});
		await expect(checkRegistered(users, bob)).resolves.toMatchObject({
			ok: true,
		});
		await expect(
			registerUser(users, { actor: bob, user: carol, githubLogin: "carol" }),
		).resolves.toMatchObject({ ok: true });
	});

	it("未登録の人は依頼も登録もできず、登録を頼むよう理由を返す", async () => {
		const { users, count } = setup();
		await expect(checkRegistered(users, bob)).resolves.toEqual({
			ok: false,
			reason: NOT_REGISTERED_REASON,
		});
		await expect(
			registerUser(users, { actor: bob, user: carol, githubLogin: "carol" }),
		).resolves.toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
		await expect(
			registerUser(users, { actor: bob, user: bob, githubLogin: "bob" }),
		).resolves.toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
		await expect(
			unregisterUser(users, { actor: bob, user: alice }),
		).resolves.toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
		expect(NOT_REGISTERED_REASON).toMatch(/登録済みの人に登録を頼んで/);
		expect(count()).toBe(1);
	});

	it("登録済みの人を登録し直すと login が変わり、前の login を返す", async () => {
		const { users } = setup();
		await registerUser(users, { actor: alice, user: bob, githubLogin: "old" });
		await expect(
			registerUser(users, { actor: alice, user: bob, githubLogin: "new" }),
		).resolves.toMatchObject({
			ok: true,
			user: { githubLogin: "new" },
			previousLogin: "old",
		});
	});

	it("GitHub の login として正しくなければ登録しない", async () => {
		const { users, count } = setup();
		const result = await registerUser(users, {
			actor: alice,
			user: bob,
			githubLogin: "bob gh",
		});
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/GitHub のユーザー名/);
		expect(count()).toBe(1);
	});

	it("登録済みの人は別の人の登録を解除でき、解除された人はもう依頼できない", async () => {
		const { users } = setup();
		await registerUser(users, { actor: alice, user: bob, githubLogin: "bob" });
		await expect(
			unregisterUser(users, { actor: alice, user: bob }),
		).resolves.toMatchObject({ ok: true, user: { githubLogin: "bob" } });
		await expect(checkRegistered(users, bob)).resolves.toMatchObject({
			ok: false,
		});
		await expect(
			unregisterUser(users, { actor: alice, user: bob }),
		).resolves.toEqual({ ok: false, reason: NOT_FOUND_REASON });
	});

	it("自分の登録は解除できない", async () => {
		const { users } = setup();
		await registerUser(users, { actor: alice, user: bob, githubLogin: "bob" });
		const result = await unregisterUser(users, { actor: alice, user: alice });
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/自分の登録は解除できません/);
		await expect(checkRegistered(users, alice)).resolves.toMatchObject({
			ok: true,
		});
	});

	it("最後の1人は、自分でも、互いに同時に解除し合っても解除されない", async () => {
		const { users, count } = setup();
		await expect(
			unregisterUser(users, { actor: alice, user: alice }),
		).resolves.toMatchObject({ ok: false });
		expect(count()).toBe(1);

		await registerUser(users, { actor: alice, user: bob, githubLogin: "bob" });
		const results = await Promise.all([
			unregisterUser(users, { actor: alice, user: bob }),
			unregisterUser(users, { actor: bob, user: alice }),
		]);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(results.find((result) => !result.ok)).toMatchObject({ ok: false });
		expect(count()).toBe(1);
	});

	it("確かめた後で解除する人の登録が先に解除されたら、解除せずにそう伝える", async () => {
		const { users, count } = setup();
		await registerUser(users, { actor: alice, user: bob, githubLogin: "bob" });
		const raced: UserRegistry = {
			find: (user) => users.find(user),
			findByGitHubLogins: (input) => users.findByGitHubLogins(input),
			register: (input) => users.register(input),
			unregister: async (input) => {
				await users.unregister({ user: alice, unregisteredBy: bob });
				return users.unregister(input);
			},
		};
		const result = await unregisterUser(raced, { actor: alice, user: bob });
		expect(!result.ok && result.reason).toMatch(/あなたの登録が解除された/);
		await expect(users.find(bob)).resolves.not.toBeNull();
		expect(count()).toBe(1);
	});

	it("解除するユーザーが分からなければ解除しない", async () => {
		const { users } = setup();
		const result = await unregisterUser(users, {
			actor: alice,
			user: { platform: "slack", userId: "" },
		});
		expect(!result.ok && result.reason).toMatch(/メンションで指定/);
	});
});
