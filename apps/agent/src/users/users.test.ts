import { describe, expect, it } from "vitest";
import { fakeD1, registerUsersIn } from "../d1.test-helper";
import type { ChatUser, Env, Platform, UserRegistry } from "../types";
import {
	checkAdmin,
	checkRegistered,
	NOT_FOUND_REASON,
	NOT_REGISTERED_REASON,
	registerUser,
	unregisterUser,
} from "./access";
import type { AdminCheck } from "./admins";
import {
	D1UserRegistry,
	isPlatformId,
	mentionedUserId,
	parseGitHubLogin,
	userRegistryFor,
} from "./registry";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const carol: ChatUser = { platform: "slack", userId: "U0CAROL" };

// Everyone is an admin in the tests of the registrations' own rules, so that the admins' rule cannot decide them.
const anyone: AdminCheck = async () => true;

/** A registry where only alice (`alice-gh`) is registered. */
function setup() {
	const { db, sqlite } = fakeD1();
	let time = 1_000;
	registerUsersIn(sqlite, [{ ...alice, githubLogin: "alice-gh" }]);
	const users = new D1UserRegistry({ db, now: () => time++ });
	const count = () =>
		Number(sqlite.prepare("SELECT count(*) AS n FROM user_links").get()?.n);
	return { db, sqlite, users, count };
}

describe("isPlatformId", () => {
	it("Teams のチャンネル ID・ユーザー ID のようにコロンを含む ID を許す", () => {
		expect(isPlatformId("19:abc123@thread.tacv2")).toBe(true);
		expect(isPlatformId("29:1abc-DEF")).toBe(true);
		expect(isPlatformId("U012AB3CD")).toBe(true);
	});

	it("空や空白を含む ID は拒む", () => {
		for (const bad of ["", "U 1", "U1\n"]) {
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
	it("本人なら、登録されていなくても自分を登録でき、登録者は本人になる", async () => {
		const { users } = setup();
		await expect(
			users.register({ user: bob, githubLogin: "bob-gh", registeredBy: bob }),
		).resolves.toEqual({
			...bob,
			githubLogin: "bob-gh",
			registeredBy: bob,
			createdAt: 1_000,
		});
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
			createdAt: 1_000,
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

	it("登録を解除しても、その人の Outlook と IMAP のメールボックスの連携は残す", async () => {
		const { users, sqlite } = setup();
		await users.register({ user: bob, githubLogin: "b", registeredBy: alice });
		for (const user of [alice, bob]) {
			sqlite
				.prepare(
					`INSERT INTO microsoft_links (platform, user_id, email, tenant_id, refresh_token, access_token,
						access_expires_at, scopes, created_at, updated_at)
					VALUES (?, ?, 'someone@example.com', 'tenant', 'v1.iv.refresh', 'v1.iv.access', 0, 'Mail.ReadWrite', 0, 0)`,
				)
				.run(user.platform, user.userId);
			sqlite
				.prepare(
					`INSERT INTO imap_accounts (platform, user_id, host, port, username, password, created_at, updated_at)
					VALUES (?, ?, 'imap.example.com', 993, 'someone', 'v1.iv.password', 0, 0)`,
				)
				.run(user.platform, user.userId);
		}
		const owners = (table: "microsoft_links" | "imap_accounts") =>
			sqlite
				.prepare(`SELECT user_id FROM ${table} ORDER BY user_id`)
				.all()
				.map((row) => row.user_id);

		await expect(
			users.unregister({ user: bob, unregisteredBy: alice }),
		).resolves.toBe(true);

		expect(owners("microsoft_links")).toEqual([alice.userId, bob.userId]);
		expect(owners("imap_accounts")).toEqual([alice.userId, bob.userId]);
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
	it("同じ DB には同じインスタンスを返す", () => {
		const { db } = fakeD1();
		const env = { DB: db } as Env;
		expect(userRegistryFor(env)).toBe(userRegistryFor({ ...env }));
	});
});

describe("管理者だけができる操作", () => {
	const onlyAlice: AdminCheck = async (user) => user.userId === alice.userId;

	it("管理者でない登録済みの人は、ほかの人の登録も解除もできず、理由を返す", async () => {
		const { users, count } = setup();
		await registerUser(
			{ users, admins: onlyAlice },
			{ actor: bob, user: bob, githubLogin: "bob" },
			"ja",
		);
		const deps = { users, admins: onlyAlice };
		const registered = await registerUser(
			deps,
			{ actor: bob, user: carol, githubLogin: "carol" },
			"ja",
		);
		expect(!registered.ok && registered.reason).toMatch(/管理者/);
		const unregistered = await unregisterUser(
			deps,
			{ actor: bob, user: alice },
			"ja",
		);
		expect(!unregistered.ok && unregistered.reason).toMatch(/管理者/);
		expect(count()).toBe(2);
	});

	it("管理者でなくても、自分の GitHub login は登録し直せる", async () => {
		const { users } = setup();
		const deps = { users, admins: onlyAlice };
		await registerUser(
			deps,
			{ actor: bob, user: bob, githubLogin: "bob" },
			"ja",
		);
		await expect(
			registerUser(deps, { actor: bob, user: bob, githubLogin: "bob2" }, "ja"),
		).resolves.toMatchObject({ ok: true, previousLogin: "bob" });
	});

	it("管理者でも未登録なら、ほかの人を登録する前に GitHub との連携を求める", async () => {
		const { users } = setup();
		await expect(
			checkAdmin({ users, admins: async () => true }, bob, "ja"),
		).resolves.toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
	});

	it("登録済みの管理者は通し、英語のスレッドでは断る理由を英語で返す", async () => {
		const { users } = setup();
		await expect(
			checkAdmin({ users, admins: onlyAlice }, alice, "en"),
		).resolves.toMatchObject({ ok: true, user: { githubLogin: "alice-gh" } });
		await registerUser(
			{ users, admins: onlyAlice },
			{ actor: bob, user: bob, githubLogin: "bob" },
			"en",
		);
		const refused = await checkAdmin({ users, admins: onlyAlice }, bob, "en");
		expect(!refused.ok && refused.reason).toMatch(/Only the agent's admins/);
	});
});

describe("登録の可否", () => {
	it("登録済みの人は別の人を登録でき、登録された人も依頼や登録ができる", async () => {
		const { users } = setup();
		await expect(checkRegistered(users, alice, "ja")).resolves.toMatchObject({
			ok: true,
			user: { githubLogin: "alice-gh" },
		});
		await expect(
			registerUser(
				{ users, admins: anyone },
				{ actor: alice, user: bob, githubLogin: "@bob-gh" },
				"ja",
			),
		).resolves.toMatchObject({
			ok: true,
			user: { ...bob, githubLogin: "bob-gh", registeredBy: alice },
			previousLogin: null,
		});
		await expect(checkRegistered(users, bob, "ja")).resolves.toMatchObject({
			ok: true,
		});
		await expect(
			registerUser(
				{ users, admins: anyone },
				{ actor: bob, user: carol, githubLogin: "carol" },
				"ja",
			),
		).resolves.toMatchObject({ ok: true });
	});

	it("未登録の人は依頼もほかの人の登録もできず、自分を登録する方法を理由で返す", async () => {
		const { users, count } = setup();
		await expect(checkRegistered(users, bob, "ja")).resolves.toEqual({
			ok: false,
			reason: NOT_REGISTERED_REASON,
		});
		await expect(
			registerUser(
				{ users, admins: anyone },
				{ actor: bob, user: carol, githubLogin: "carol" },
				"ja",
			),
		).resolves.toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
		await expect(
			unregisterUser(
				{ users, admins: anyone },
				{ actor: bob, user: alice },
				"ja",
			),
		).resolves.toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
		expect(NOT_REGISTERED_REASON).toMatch(/GitHub との連携/);
		expect(NOT_REGISTERED_REASON).toMatch(/GitHub のユーザー名/);
		expect(count()).toBe(1);
	});

	it("未登録の人は自分を登録でき、その後は依頼や登録ができる", async () => {
		const { users } = setup();
		await expect(
			registerUser(
				{ users, admins: anyone },
				{ actor: bob, user: bob, githubLogin: "@bob-gh" },
				"ja",
			),
		).resolves.toMatchObject({
			ok: true,
			user: { ...bob, githubLogin: "bob-gh", registeredBy: bob },
			previousLogin: null,
		});
		await expect(checkRegistered(users, bob, "ja")).resolves.toMatchObject({
			ok: true,
		});
		await expect(
			registerUser(
				{ users, admins: anyone },
				{ actor: bob, user: carol, githubLogin: "carol" },
				"ja",
			),
		).resolves.toMatchObject({ ok: true });
	});

	it("自分の登録でも GitHub の login として正しくなければ登録しない", async () => {
		const { users, count } = setup();
		await expect(
			registerUser(
				{ users, admins: anyone },
				{ actor: bob, user: bob, githubLogin: "bob gh" },
				"ja",
			),
		).resolves.toMatchObject({ ok: false });
		expect(count()).toBe(1);
	});

	it("登録済みの人を登録し直すと login が変わり、前の login を返す", async () => {
		const { users } = setup();
		await registerUser(
			{ users, admins: anyone },
			{ actor: alice, user: bob, githubLogin: "old" },
			"ja",
		);
		await expect(
			registerUser(
				{ users, admins: anyone },
				{ actor: alice, user: bob, githubLogin: "new" },
				"ja",
			),
		).resolves.toMatchObject({
			ok: true,
			user: { githubLogin: "new" },
			previousLogin: "old",
		});
	});

	it("GitHub の login として正しくなければ登録しない", async () => {
		const { users, count } = setup();
		const result = await registerUser(
			{ users, admins: anyone },
			{ actor: alice, user: bob, githubLogin: "bob gh" },
			"ja",
		);
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/GitHub のユーザー名/);
		expect(count()).toBe(1);
	});

	it("登録済みの人は別の人の登録を解除でき、解除された人はもう依頼できない", async () => {
		const { users } = setup();
		await registerUser(
			{ users, admins: anyone },
			{ actor: alice, user: bob, githubLogin: "bob" },
			"ja",
		);
		await expect(
			unregisterUser(
				{ users, admins: anyone },
				{ actor: alice, user: bob },
				"ja",
			),
		).resolves.toMatchObject({ ok: true, user: { githubLogin: "bob" } });
		await expect(checkRegistered(users, bob, "ja")).resolves.toMatchObject({
			ok: false,
		});
		await expect(
			unregisterUser(
				{ users, admins: anyone },
				{ actor: alice, user: bob },
				"ja",
			),
		).resolves.toEqual({ ok: false, reason: NOT_FOUND_REASON });
	});

	it("自分の登録は解除できない", async () => {
		const { users } = setup();
		await registerUser(
			{ users, admins: anyone },
			{ actor: alice, user: bob, githubLogin: "bob" },
			"ja",
		);
		const result = await unregisterUser(
			{ users, admins: anyone },
			{ actor: alice, user: alice },
			"ja",
		);
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/自分の登録は解除できません/);
		await expect(checkRegistered(users, alice, "ja")).resolves.toMatchObject({
			ok: true,
		});
	});

	it("最後の1人は、自分でも、互いに同時に解除し合っても解除されない", async () => {
		const { users, count } = setup();
		await expect(
			unregisterUser(
				{ users, admins: anyone },
				{ actor: alice, user: alice },
				"ja",
			),
		).resolves.toMatchObject({ ok: false });
		expect(count()).toBe(1);

		await registerUser(
			{ users, admins: anyone },
			{ actor: alice, user: bob, githubLogin: "bob" },
			"ja",
		);
		const results = await Promise.all([
			unregisterUser(
				{ users, admins: anyone },
				{ actor: alice, user: bob },
				"ja",
			),
			unregisterUser(
				{ users, admins: anyone },
				{ actor: bob, user: alice },
				"ja",
			),
		]);
		expect(results.filter((result) => result.ok)).toHaveLength(1);
		expect(results.find((result) => !result.ok)).toMatchObject({ ok: false });
		expect(count()).toBe(1);
	});

	it("確かめた後で解除する人の登録が先に解除されたら、解除せずにそう伝える", async () => {
		const { users, count } = setup();
		await registerUser(
			{ users, admins: anyone },
			{ actor: alice, user: bob, githubLogin: "bob" },
			"ja",
		);
		const raced: UserRegistry = {
			find: (user) => users.find(user),
			findByGitHubLogins: (input) => users.findByGitHubLogins(input),
			register: (input) => users.register(input),
			unregister: async (input) => {
				await users.unregister({ user: alice, unregisteredBy: bob });
				return users.unregister(input);
			},
		};
		const result = await unregisterUser(
			{ users: raced, admins: anyone },
			{ actor: alice, user: bob },
			"ja",
		);
		expect(!result.ok && result.reason).toMatch(/あなたの登録が解除された/);
		await expect(users.find(bob)).resolves.not.toBeNull();
		expect(count()).toBe(1);
	});

	it("解除するユーザーが分からなければ解除しない", async () => {
		const { users } = setup();
		const result = await unregisterUser(
			{ users, admins: anyone },
			{ actor: alice, user: { platform: "slack", userId: "" } },
			"ja",
		);
		expect(!result.ok && result.reason).toMatch(/メンションで指定/);
	});

	it("英語のスレッドでは断る理由を英語で返す", async () => {
		const { users } = setup();
		await expect(checkRegistered(users, bob, "en")).resolves.toEqual({
			ok: false,
			reason:
				"This needs your GitHub account to be linked. Tell me your GitHub username and I will link it.",
		});
		const reasons = await Promise.all([
			registerUser(
				{ users, admins: anyone },
				{ actor: alice, user: bob, githubLogin: "bob gh" },
				"en",
			),
			registerUser(
				{ users, admins: anyone },
				{
					actor: alice,
					user: { platform: "slack", userId: "" },
					githubLogin: "bob",
				},
				"en",
			),
			unregisterUser(
				{ users, admins: anyone },
				{ actor: alice, user: alice },
				"en",
			),
			unregisterUser(
				{ users, admins: anyone },
				{ actor: alice, user: { platform: "slack", userId: "" } },
				"en",
			),
			unregisterUser(
				{ users, admins: anyone },
				{ actor: alice, user: carol },
				"en",
			),
		]);
		expect(reasons.map((result) => !result.ok && result.reason)).toEqual([
			'"bob gh" is not a valid GitHub username. Use up to 39 letters, digits and hyphens.',
			"I could not tell whom to register. Please mention them.",
			"You cannot remove your own registration. Please ask another admin.",
			"I could not tell whose registration to remove. Please mention them.",
			"That user is not registered.",
		]);
	});
});
