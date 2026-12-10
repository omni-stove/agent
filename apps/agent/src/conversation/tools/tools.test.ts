import { describe, expect, it } from "vitest";
import { D1ChannelBindings } from "../../channels/store";
import { fakeD1, registerUsersIn } from "../../d1.test-helper";
import type { Locale } from "../../i18n/locale";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { type AdminCheck, D1AdminRoster } from "../../users/admins";
import { D1UserRegistry } from "../../users/registry";
import { ToolError } from "../errors";
import { postedRejection } from "../posted-error.test-helper";
import { grantAdminTool, revokeAdminTool } from "./grant-admin";
import { linkChannelTool } from "./link-channel";
import { registerUserTool } from "./register-user";
import { unlinkChannelTool } from "./unlink-channel";
import { unregisterUserTool } from "./unregister-user";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const mallory: ChatUser = { platform: "slack", userId: "U0MALLORY" };

/** A registry where alice (`alice-gh`, an admin) and bob (`bob-gh`, registered by alice) are. */
async function setup() {
	const { db, sqlite } = fakeD1();
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: "U0ALICE", githubLogin: "alice-gh" },
	]);
	const users = new D1UserRegistry({ db });
	await users.register({
		user: bob,
		githubLogin: "bob-gh",
		registeredBy: alice,
	});
	const context = (user: ChatUser, locale: Locale = "ja") =>
		({ threadId: "slack:C0DEV:1.0", user, locale }) as unknown as ToolContext;
	const admins: AdminCheck = async (user) => user.userId === alice.userId;
	return { users, admins, context, db };
}

describe("register_user", () => {
	it("登録済みの人の GitHub login を訂正し、前の login を返す", async () => {
		const { users, admins, context } = await setup();
		const tool = registerUserTool({ users, admins });
		const input = { user_id: "<@U0BOB>", github_login: "bob-new" };
		await expect(tool.run(input, context(alice))).resolves.toEqual({
			reply: "<@U0BOB> の GitHub のログインを bob-gh から bob-new に直しました",
			user_id: "U0BOB",
			github_login: "bob-new",
			previous_login: "bob-gh",
		});
	});

	it("英語のスレッドでは登録と訂正を英語で伝える", async () => {
		const { users, admins, context } = await setup();
		const tool = registerUserTool({ users, admins });
		const registered = await tool.run(
			{ user_id: "<@U0MALLORY>", github_login: "mallory-gh" },
			context(alice, "en"),
		);
		expect(registered.reply).toBe(
			"Registered <@U0MALLORY> as mallory-gh on GitHub.",
		);
		const corrected = await tool.run(
			{ user_id: "<@U0BOB>", github_login: "bob-new" },
			context(alice, "en"),
		);
		expect(corrected.reply).toBe(
			"Changed <@U0BOB>'s GitHub login from bob-gh to bob-new.",
		);
	});
});

describe("管理者でない登録済みの人", () => {
	it("ほかの人の登録・解除と、チャンネルの紐付け・外しを理由を添えて断られ、何も変わらない", async () => {
		const { users, admins, context, db } = await setup();
		const bindings = new D1ChannelBindings(db);
		const before = await bindings.load();
		const channel = { platform: "slack", channelId: "C0DEV" } as const;
		const runs = [
			registerUserTool({ users, admins }).run(
				{ user_id: "<@U0MALLORY>", github_login: "mallory-gh" },
				context(bob),
			),
			unregisterUserTool({ users, admins }).run(
				{ user_id: "<@U0ALICE>" },
				context(bob),
			),
			linkChannelTool({ users, admins, bindings, channel }).run(
				{ repo: "acme/app" },
				context(bob),
			),
			unlinkChannelTool({ users, admins, bindings, channel }).run(
				{},
				context(bob),
			),
		];
		for (const run of runs) {
			await expect(run).rejects.toBeInstanceOf(ToolError);
			await expect(postedRejection(run)).resolves.toMatch(/管理者/);
		}
		await expect(users.find(mallory)).resolves.toBeNull();
		await expect(users.find(alice)).resolves.not.toBeNull();
		await expect(bindings.load()).resolves.toEqual(before);
	});

	it("自分の GitHub login は直せる", async () => {
		const { users, admins, context } = await setup();
		await expect(
			registerUserTool({ users, admins }).run(
				{ github_login: "bob-new" },
				context(bob),
			),
		).resolves.toMatchObject({
			github_login: "bob-new",
			previous_login: "bob-gh",
		});
	});

	it("読めない GitHub login や相手は、理由をモデルに返す", async () => {
		const { users, admins, context } = await setup();
		const tool = registerUserTool({ users, admins });
		const login = tool.run({ github_login: "bob new" }, context(bob));
		await expect(login).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(login)).resolves.toBeNull();
		const user = tool.run(
			{ user_id: "", github_login: "someone" },
			context(alice),
		);
		await expect(user).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(user)).resolves.toBeNull();
	});
});

describe("unregister_user", () => {
	it("tool として登録でき、メンションの相手の登録を解除する", async () => {
		const { users, admins, context } = await setup();
		const tool = unregisterUserTool({ users, admins });
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "unregister_user",
			input_schema: { required: ["user_id"] },
		});
		const run = tool.run({ user_id: "<@U0BOB|bob>" }, context(alice));
		await expect(run).resolves.toEqual({
			reply: "<@U0BOB>（GitHub の bob-gh）の登録を外しました",
			user_id: "U0BOB",
			github_login: "bob-gh",
		});
		await expect(users.find(bob)).resolves.toBeNull();
	});

	it("英語のスレッドでは解除を英語で伝える", async () => {
		const { users, admins, context } = await setup();
		const tool = unregisterUserTool({ users, admins });
		const output = await tool.run(
			{ user_id: "<@U0BOB>" },
			context(alice, "en"),
		);
		expect(output.reply).toBe(
			"Removed the registration of <@U0BOB> (bob-gh on GitHub).",
		);
	});

	it("自分自身・未登録の相手・未登録の呼び手は理由を添えて断る", async () => {
		const { users, admins, context } = await setup();
		const tool = unregisterUserTool({ users, admins });
		const refusals: [ChatUser, string, RegExp][] = [
			[alice, "<@U0ALICE>", /自分の登録は解除できません/],
			[alice, "<@U0MALLORY>", /そのユーザーは登録されていません/],
			[mallory, "<@U0BOB>", /GitHub との連携が要ります/],
		];
		for (const [caller, userId, reason] of refusals) {
			const run = tool.run({ user_id: userId }, context(caller));
			await expect(run).rejects.toBeInstanceOf(ToolError);
			await expect(postedRejection(run)).resolves.toMatch(reason);
		}
		await expect(users.find(alice)).resolves.not.toBeNull();
		await expect(users.find(bob)).resolves.not.toBeNull();
	});

	it("英語のスレッドでは断る理由を英語で添える", async () => {
		const { users, admins, context } = await setup();
		const tool = unregisterUserTool({ users, admins });
		const run = tool.run({ user_id: "<@U0BOB>" }, context(mallory, "en"));
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(run).rejects.toThrow(
			"This needs your GitHub account to be linked. Tell me your GitHub username and I will link it.",
		);
	});
});

describe("link_channel / unlink_channel", () => {
	const dev = { platform: "slack", channelId: "C0DEV" } as const;
	const general = { platform: "slack", channelId: "C0GENERAL" } as const;

	/** A setup where dev is bound to acme/app. */
	async function bound() {
		const { users, admins, context, db } = await setup();
		const bindings = new D1ChannelBindings(db, () => 1);
		await bindings.bind({ channel: dev, repo: "acme/app", actor: "alice-gh" });
		const deps = { users, admins, bindings };
		return { context, bindings, deps };
	}

	async function repoOf(bindings: D1ChannelBindings, channelId: string) {
		const { channels } = await bindings.load();
		return channels.find((b) => b.channelId === channelId)?.repo ?? null;
	}

	it("tool として登録でき、紐付けをその場で外して元の repo を返す", async () => {
		const { context, bindings, deps } = await bound();
		const tool = unlinkChannelTool({ ...deps, channel: dev });
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({ name: "unlink_channel" });
		await expect(tool.run({}, context(alice))).resolves.toEqual({
			reply:
				"このチャンネルと acme/app の紐付けを外しました。以後このチャンネルの依頼は起票されません",
			previous_repo: "acme/app",
		});
		expect(await repoOf(bindings, "C0DEV")).toBeNull();
	});

	it("紐付けの無いチャンネルは断る", async () => {
		const { context, deps } = await bound();
		const tool = unlinkChannelTool({ ...deps, channel: general });
		const run = tool.run({}, context(alice));
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(run)).resolves.toMatch(
			/どの repo にも紐付いていない/,
		);
	});

	it("もう紐付いている repo は理由をそのまま投稿し、読めない repo は理由をモデルに返す", async () => {
		const { context, deps } = await bound();
		const tool = linkChannelTool({ ...deps, channel: dev });
		await expect(
			postedRejection(tool.run({ repo: "acme/app" }, context(alice))),
		).resolves.toMatch(/既に acme\/app に紐付いています/);
		await expect(
			postedRejection(tool.run({ repo: "acme" }, context(alice))),
		).resolves.toBeNull();
	});

	it("紐付けと付け替えをその場で行い、そう伝える", async () => {
		const { context, bindings, deps } = await bound();
		const bind = linkChannelTool({ ...deps, channel: general });
		const rebind = linkChannelTool({ ...deps, channel: dev });
		await expect(
			bind.run({ repo: "acme/web" }, context(alice)),
		).resolves.toEqual({
			reply: "このチャンネルの依頼の起票先を acme/web にしました",
			previous_repo: null,
		});
		await expect(
			rebind.run({ repo: "acme/web" }, context(alice)),
		).resolves.toEqual({
			reply: "このチャンネルの依頼の起票先を acme/app から acme/web にしました",
			previous_repo: "acme/app",
		});
		expect(await repoOf(bindings, "C0GENERAL")).toBe("acme/web");
		expect(await repoOf(bindings, "C0DEV")).toBe("acme/web");
	});

	it("英語のスレッドでは英語で伝える", async () => {
		const { context, deps } = await bound();
		const bind = linkChannelTool({ ...deps, channel: general });
		const rebind = linkChannelTool({ ...deps, channel: dev });
		const unbind = unlinkChannelTool({ ...deps, channel: dev });
		const replies = [
			(await bind.run({ repo: "acme/web" }, context(alice, "en"))).reply,
			(await rebind.run({ repo: "acme/web" }, context(alice, "en"))).reply,
			(await unbind.run({}, context(alice, "en"))).reply,
		];
		expect(replies).toEqual([
			"This channel's requests are now filed to acme/web.",
			"This channel's requests are now filed to acme/web instead of acme/app.",
			"Unbound this channel from acme/web. Requests in this channel are no longer filed.",
		]);
	});
});

describe("grant_admin / revoke_admin", () => {
	const carol: ChatUser = { platform: "slack", userId: "U0CAROL" };

	/** alice is the root admin; bob is registered and appointed nothing yet. */
	async function adminSetup() {
		const { users, context } = await setup();
		const roster = new D1AdminRoster({ db: fakeD1().db });
		const root: AdminCheck = async (user) => user.userId === alice.userId;
		const deps = { users, root, roster };
		return {
			roster,
			context,
			grant: grantAdminTool(deps),
			revoke: revokeAdminTool(deps),
		};
	}

	it("ルートの管理者がメンションの相手を任命し、解任する", async () => {
		const { roster, context, grant, revoke } = await adminSetup();
		await expect(
			grant.run({ user_id: "<@U0BOB|bob>" }, context(alice)),
		).resolves.toEqual({
			reply: "<@U0BOB> を agent の管理者に任命しました",
			user_id: "U0BOB",
		});
		await expect(roster.find(bob)).resolves.toMatchObject({ grantedBy: alice });
		await expect(
			revoke.run({ user_id: "<@U0BOB>" }, context(alice, "en")),
		).resolves.toEqual({
			reply: "Dismissed <@U0BOB> as an admin of the agent.",
			user_id: "U0BOB",
		});
		await expect(roster.find(bob)).resolves.toBeNull();
	});

	it("任命された管理者は、ほかの人を任命も解任もできない", async () => {
		const { roster, context, grant, revoke } = await adminSetup();
		await roster.grant({ user: bob, grantedBy: alice });
		await roster.grant({ user: carol, grantedBy: alice });
		for (const run of [
			grant.run({ user_id: "<@U0MALLORY>" }, context(bob)),
			revoke.run({ user_id: "<@U0CAROL>" }, context(bob)),
		]) {
			await expect(run).rejects.toBeInstanceOf(ToolError);
			await expect(postedRejection(run)).resolves.toMatch(/任命と解任は/);
		}
		await expect(roster.find(carol)).resolves.not.toBeNull();
		await expect(roster.find(mallory)).resolves.toBeNull();
	});

	it("自分自身・ルートの管理者・任命済みの人の任命と、任命されていない人の解任は断る", async () => {
		const { roster, context, grant, revoke } = await adminSetup();
		await roster.grant({ user: bob, grantedBy: alice });
		const refusals: [Promise<unknown>, RegExp][] = [
			[grant.run({ user_id: "<@U0ALICE>" }, context(alice)), /自分自身/],
			[revoke.run({ user_id: "<@U0ALICE>" }, context(alice)), /自分自身/],
			[grant.run({ user_id: "<@U0BOB>" }, context(alice)), /すでに/],
			[revoke.run({ user_id: "<@U0CAROL>" }, context(alice)), /任命された/],
		];
		for (const [run, reason] of refusals) {
			await expect(run).rejects.toBeInstanceOf(ToolError);
			await expect(postedRejection(run)).resolves.toMatch(reason);
		}
	});

	it("読めない相手は、理由をモデルに返す", async () => {
		const { context, grant } = await adminSetup();
		const run = grant.run({ user_id: "" }, context(alice));
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(run)).resolves.toBeNull();
	});

	it("ルートの管理者を任命しようとすると、任命しなくても管理者だと伝える", async () => {
		const { users, context } = await setup();
		const roster = new D1AdminRoster({ db: fakeD1().db });
		const grant = grantAdminTool({ users, roster, root: async () => true });
		const run = grant.run({ user_id: "<@U0BOB>" }, context(alice));
		await expect(postedRejection(run)).resolves.toMatch(/任命しなくても/);
		await expect(roster.find(bob)).resolves.toBeNull();
	});

	it("未登録の人には、先に GitHub との連携を求める", async () => {
		const { roster, context, grant } = await adminSetup();
		const run = grant.run({ user_id: "<@U0BOB>" }, context(mallory));
		await expect(postedRejection(run)).resolves.toMatch(
			/GitHub との連携が要ります/,
		);
		await expect(roster.find(bob)).resolves.toBeNull();
	});
});
