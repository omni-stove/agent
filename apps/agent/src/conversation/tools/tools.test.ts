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
import { adminTool } from "./admin";
import { channelBindingTool } from "./channel-binding";
import type { SetOrRemove } from "./set-or-remove";
import { userRegistrationTool } from "./user-registration";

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

describe("user_registration", () => {
	it("tool として登録でき、受け取るのは action だけが必須", async () => {
		const { users, admins } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "user_registration",
			input_schema: {
				required: ["action"],
				properties: { action: { enum: ["set", "remove"] } },
			},
		});
	});

	it("set で登録済みの人の GitHub login を訂正し、前の login を返す", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const input = {
			action: "set",
			user_id: "<@U0BOB>",
			github_login: "bob-new",
		} as const;
		await expect(tool.run(input, context(alice))).resolves.toEqual({
			reply: "<@U0BOB> の GitHub のログインを bob-gh から bob-new に直しました",
			user_id: "U0BOB",
			github_login: "bob-new",
			previous_login: "bob-gh",
		});
	});

	it("英語のスレッドでは登録と訂正を英語で伝える", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const registered = await tool.run(
			{ action: "set", user_id: "<@U0MALLORY>", github_login: "mallory-gh" },
			context(alice, "en"),
		);
		expect(registered.reply).toBe(
			"Registered <@U0MALLORY> as mallory-gh on GitHub.",
		);
		const corrected = await tool.run(
			{ action: "set", user_id: "<@U0BOB>", github_login: "bob-new" },
			context(alice, "en"),
		);
		expect(corrected.reply).toBe(
			"Changed <@U0BOB>'s GitHub login from bob-gh to bob-new.",
		);
	});

	it("未登録の人は user_id なしの set で自分を登録できる", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		await expect(
			tool.run({ action: "set", github_login: "mallory-gh" }, context(mallory)),
		).resolves.toMatchObject({
			user_id: "U0MALLORY",
			github_login: "mallory-gh",
			previous_login: null,
		});
		await expect(users.find(mallory)).resolves.toMatchObject({
			githubLogin: "mallory-gh",
		});
	});

	it("github_login の無い set と user_id の無い remove は、理由をモデルに返す", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const set = tool.run({ action: "set" }, context(bob));
		await expect(set).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(set)).resolves.toBeNull();
		const remove = tool.run({ action: "remove" }, context(alice));
		await expect(remove).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(remove)).resolves.toBeNull();
		await expect(users.find(bob)).resolves.toMatchObject({
			githubLogin: "bob-gh",
		});
	});

	it("set・remove 以外の action は、受け付ける action を挙げてモデルに返す", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const run = tool.run(
			{ action: "delete" as SetOrRemove, user_id: "<@U0BOB>" },
			context(alice),
		);
		await expect(run).rejects.toThrow(/set・remove/);
		await expect(postedRejection(run)).resolves.toBeNull();
		await expect(users.find(bob)).resolves.not.toBeNull();
	});
});

describe("管理者でない登録済みの人", () => {
	it("ほかの人の登録・解除と、チャンネルの紐付け・外しを理由を添えて断られ、何も変わらない", async () => {
		const { users, admins, context, db } = await setup();
		const bindings = new D1ChannelBindings(db);
		const before = await bindings.load();
		const channel = { platform: "slack", channelId: "C0DEV" } as const;
		const registration = userRegistrationTool({ users, admins });
		const binding = channelBindingTool({ users, admins, bindings, channel });
		const runs = [
			registration.run(
				{ action: "set", user_id: "<@U0MALLORY>", github_login: "mallory-gh" },
				context(bob),
			),
			registration.run(
				{ action: "remove", user_id: "<@U0ALICE>" },
				context(bob),
			),
			binding.run({ action: "set", repo: "acme/app" }, context(bob)),
			binding.run({ action: "remove" }, context(bob)),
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
			userRegistrationTool({ users, admins }).run(
				{ action: "set", github_login: "bob-new" },
				context(bob),
			),
		).resolves.toMatchObject({
			github_login: "bob-new",
			previous_login: "bob-gh",
		});
	});

	it("読めない GitHub login や相手は、理由をモデルに返す", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const login = tool.run(
			{ action: "set", github_login: "bob new" },
			context(bob),
		);
		await expect(login).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(login)).resolves.toBeNull();
		const user = tool.run(
			{ action: "set", user_id: "", github_login: "someone" },
			context(alice),
		);
		await expect(user).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(user)).resolves.toBeNull();
	});
});

describe("user_registration の remove", () => {
	it("メンションの相手の登録を解除する", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const run = tool.run(
			{ action: "remove", user_id: "<@U0BOB|bob>" },
			context(alice),
		);
		await expect(run).resolves.toEqual({
			reply: "<@U0BOB>（GitHub の bob-gh）の登録を外しました",
			user_id: "U0BOB",
			github_login: "bob-gh",
		});
		await expect(users.find(bob)).resolves.toBeNull();
	});

	it("英語のスレッドでは解除を英語で伝える", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const output = await tool.run(
			{ action: "remove", user_id: "<@U0BOB>" },
			context(alice, "en"),
		);
		expect(output.reply).toBe(
			"Removed the registration of <@U0BOB> (bob-gh on GitHub).",
		);
	});

	it("自分自身・未登録の相手・未登録の呼び手は理由を添えて断る", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const refusals: [ChatUser, string, RegExp][] = [
			[alice, "<@U0ALICE>", /自分の登録は解除できません/],
			[alice, "<@U0MALLORY>", /そのユーザーは登録されていません/],
			[mallory, "<@U0BOB>", /GitHub との連携が要ります/],
		];
		for (const [caller, userId, reason] of refusals) {
			const run = tool.run(
				{ action: "remove", user_id: userId },
				context(caller),
			);
			await expect(run).rejects.toBeInstanceOf(ToolError);
			await expect(postedRejection(run)).resolves.toMatch(reason);
		}
		await expect(users.find(alice)).resolves.not.toBeNull();
		await expect(users.find(bob)).resolves.not.toBeNull();
	});

	it("英語のスレッドでは断る理由を英語で添える", async () => {
		const { users, admins, context } = await setup();
		const tool = userRegistrationTool({ users, admins });
		const run = tool.run(
			{ action: "remove", user_id: "<@U0BOB>" },
			context(mallory, "en"),
		);
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(run).rejects.toThrow(
			"This needs your GitHub account to be linked. Tell me your GitHub username and I will link it.",
		);
	});
});

describe("channel_binding", () => {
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

	it("tool として登録でき、remove で紐付けをその場で外して元の repo を返す", async () => {
		const { context, bindings, deps } = await bound();
		const tool = channelBindingTool({ ...deps, channel: dev });
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "channel_binding",
			input_schema: { required: ["action"] },
		});
		await expect(
			tool.run({ action: "remove" }, context(alice)),
		).resolves.toEqual({
			reply:
				"このチャンネルと acme/app の紐付けを外しました。以後このチャンネルの依頼は起票されません",
			previous_repo: "acme/app",
		});
		expect(await repoOf(bindings, "C0DEV")).toBeNull();
	});

	it("紐付けの無いチャンネルの remove は断る", async () => {
		const { context, deps } = await bound();
		const tool = channelBindingTool({ ...deps, channel: general });
		const run = tool.run({ action: "remove" }, context(alice));
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(run)).resolves.toMatch(
			/どの repo にも紐付いていない/,
		);
	});

	it("もう紐付いている repo は理由をそのまま投稿し、読めない repo や repo の無い set は理由をモデルに返す", async () => {
		const { context, deps } = await bound();
		const tool = channelBindingTool({ ...deps, channel: dev });
		await expect(
			postedRejection(
				tool.run({ action: "set", repo: "acme/app" }, context(alice)),
			),
		).resolves.toMatch(/既に acme\/app に紐付いています/);
		await expect(
			postedRejection(
				tool.run({ action: "set", repo: "acme" }, context(alice)),
			),
		).resolves.toBeNull();
		await expect(
			postedRejection(tool.run({ action: "set" }, context(alice))),
		).resolves.toBeNull();
	});

	it("set で紐付けと付け替えをその場で行い、そう伝える", async () => {
		const { context, bindings, deps } = await bound();
		const bind = channelBindingTool({ ...deps, channel: general });
		const rebind = channelBindingTool({ ...deps, channel: dev });
		await expect(
			bind.run({ action: "set", repo: "acme/web" }, context(alice)),
		).resolves.toEqual({
			reply: "このチャンネルの依頼の起票先を acme/web にしました",
			previous_repo: null,
		});
		await expect(
			rebind.run({ action: "set", repo: "acme/web" }, context(alice)),
		).resolves.toEqual({
			reply: "このチャンネルの依頼の起票先を acme/app から acme/web にしました",
			previous_repo: "acme/app",
		});
		expect(await repoOf(bindings, "C0GENERAL")).toBe("acme/web");
		expect(await repoOf(bindings, "C0DEV")).toBe("acme/web");
	});

	it("英語のスレッドでは英語で伝える", async () => {
		const { context, deps } = await bound();
		const bind = channelBindingTool({ ...deps, channel: general });
		const rebind = channelBindingTool({ ...deps, channel: dev });
		const en = context(alice, "en");
		const replies = [
			(await bind.run({ action: "set", repo: "acme/web" }, en)).reply,
			(await rebind.run({ action: "set", repo: "acme/web" }, en)).reply,
			(await rebind.run({ action: "remove" }, en)).reply,
		];
		expect(replies).toEqual([
			"This channel's requests are now filed to acme/web.",
			"This channel's requests are now filed to acme/web instead of acme/app.",
			"Unbound this channel from acme/web. Requests in this channel are no longer filed.",
		]);
	});

	it("set・remove 以外の action は、紐付けを変えずに受け付ける action を挙げて断る", async () => {
		const { context, bindings, deps } = await bound();
		const tool = channelBindingTool({ ...deps, channel: dev });
		const run = tool.run(
			{ action: "unlink" as SetOrRemove },
			context(alice, "en"),
		);
		await expect(run).rejects.toThrow(/set or remove/);
		await expect(postedRejection(run)).resolves.toBeNull();
		expect(await repoOf(bindings, "C0DEV")).toBe("acme/app");
	});
});

describe("管理者でない人の channel_binding の set", () => {
	const dev = { platform: "slack", channelId: "C0DEV" } as const;
	const carol: ChatUser = { platform: "slack", userId: "U0CAROL" };

	/** alice and carol are the admins whom bob's requests mention; dev is bound to acme/app. */
	async function requesting() {
		const { users, context, db } = await setup();
		const isAdmin = async (user: ChatUser) =>
			user.userId === alice.userId || user.userId === carol.userId;
		const admins: AdminCheck = Object.assign(isAdmin, {
			list: async () => [alice, carol],
		});
		const bindings = new D1ChannelBindings(db, () => 1);
		await bindings.bind({ channel: dev, repo: "acme/app", actor: "alice-gh" });
		const tool = channelBindingTool({ users, admins, bindings, channel: dev });
		const repoOfDev = async () =>
			(await bindings.load()).channels.find((b) => b.channelId === "C0DEV")
				?.repo ?? null;
		return { tool, context, repoOfDev };
	}

	it("紐付けずに、管理者へのメンションつきで依頼を返し、管理者が同じ set を頼めば紐付く", async () => {
		const { tool, context, repoOfDev } = await requesting();
		await expect(
			tool.run(
				{ action: "set", repo: "https://github.com/acme/web" },
				context(bob),
			),
		).resolves.toEqual({
			reply:
				"<@U0ALICE> <@U0CAROL> <@U0BOB> から、このチャンネルを acme/web に紐付けてほしいと依頼がありました。紐付けてよければ、このスレッドで agent に「紐付けて」と頼んでください",
			requested_repo: "acme/web",
			asked_admins: ["U0ALICE", "U0CAROL"],
		});
		expect(await repoOfDev()).toBe("acme/app");
		await expect(
			tool.run({ action: "set", repo: "acme/web" }, context(alice)),
		).resolves.toEqual({
			reply: "このチャンネルの依頼の起票先を acme/app から acme/web にしました",
			previous_repo: "acme/app",
		});
		expect(await repoOfDev()).toBe("acme/web");
	});

	it("英語のスレッドでは英語で頼む", async () => {
		const { tool, context } = await requesting();
		const output = await tool.run(
			{ action: "set", repo: "acme/web" },
			context(bob, "en"),
		);
		expect(output.reply).toBe(
			"<@U0ALICE> <@U0CAROL> <@U0BOB> asks to bind this channel to acme/web. To bind it, ask the agent in this thread to bind it.",
		);
	});

	it("GitHub と連携していない人も頼める", async () => {
		const { tool, context } = await requesting();
		await expect(
			tool.run({ action: "set", repo: "acme/web" }, context(mallory)),
		).resolves.toMatchObject({ asked_admins: ["U0ALICE", "U0CAROL"] });
	});

	it("読めない repo は理由をモデルに返し、もう紐付いている repo は理由をそのまま投稿する", async () => {
		const { tool, context } = await requesting();
		await expect(
			postedRejection(tool.run({ action: "set", repo: "acme" }, context(bob))),
		).resolves.toBeNull();
		await expect(
			postedRejection(
				tool.run({ action: "set", repo: "acme/app" }, context(bob)),
			),
		).resolves.toMatch(/既に acme\/app に紐付いています/);
	});

	it("メンションできる管理者がいなければ、これまでどおり断る", async () => {
		const { users, context, db } = await setup();
		const admins: AdminCheck = Object.assign(
			async (user: ChatUser) => user.userId === alice.userId,
			{ list: async () => [] },
		);
		const bindings = new D1ChannelBindings(db);
		const tool = channelBindingTool({ users, admins, bindings, channel: dev });
		const before = await bindings.load();
		await expect(
			postedRejection(
				tool.run({ action: "set", repo: "acme/web" }, context(bob)),
			),
		).resolves.toMatch(/管理者だけができます/);
		expect(await bindings.load()).toEqual(before);
	});

	it("remove は頼まずに断る", async () => {
		const { tool, context, repoOfDev } = await requesting();
		await expect(
			postedRejection(tool.run({ action: "remove" }, context(bob))),
		).resolves.toMatch(/管理者だけができます/);
		expect(await repoOfDev()).toBe("acme/app");
	});
});

describe("admin", () => {
	const carol: ChatUser = { platform: "slack", userId: "U0CAROL" };

	/** alice is the root admin; bob is registered and appointed nothing yet. */
	async function adminSetup() {
		const { users, context } = await setup();
		const roster = new D1AdminRoster({ db: fakeD1().db });
		const root: AdminCheck = async (user) => user.userId === alice.userId;
		const tool = adminTool({ users, root, roster });
		const call = (action: SetOrRemove) => (userId: string, at: ToolContext) =>
			tool.run({ action, user_id: userId }, at);
		return {
			roster,
			context,
			tool,
			grant: call("set"),
			revoke: call("remove"),
		};
	}

	it("tool として登録でき、action と user_id が必須で、説明文はほかのツールを指さない", async () => {
		const { tool } = await adminSetup();
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "admin",
			input_schema: { required: ["action", "user_id"] },
		});
		expect(definition?.description).not.toMatch(/_admin|user_registration/);
	});

	it("ルートの管理者が set でメンションの相手を任命し、remove で解任する", async () => {
		const { roster, context, grant, revoke } = await adminSetup();
		await expect(grant("<@U0BOB|bob>", context(alice))).resolves.toEqual({
			reply: "<@U0BOB> を agent の管理者に任命しました",
			user_id: "U0BOB",
		});
		await expect(roster.find(bob)).resolves.toMatchObject({ grantedBy: alice });
		await expect(revoke("<@U0BOB>", context(alice, "en"))).resolves.toEqual({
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
			grant("<@U0MALLORY>", context(bob)),
			revoke("<@U0CAROL>", context(bob)),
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
			[grant("<@U0ALICE>", context(alice)), /自分自身/],
			[revoke("<@U0ALICE>", context(alice)), /自分自身/],
			[grant("<@U0BOB>", context(alice)), /すでに/],
			[revoke("<@U0CAROL>", context(alice)), /任命された/],
		];
		for (const [run, reason] of refusals) {
			await expect(run).rejects.toBeInstanceOf(ToolError);
			await expect(postedRejection(run)).resolves.toMatch(reason);
		}
	});

	it("読めない相手は、理由をモデルに返す", async () => {
		const { context, grant } = await adminSetup();
		const run = grant("", context(alice));
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(postedRejection(run)).resolves.toBeNull();
	});

	it("set・remove 以外の action は、任命も解任もせずに受け付ける action を挙げて断る", async () => {
		const { roster, context, tool } = await adminSetup();
		const run = tool.run(
			{ action: "grant" as SetOrRemove, user_id: "<@U0BOB>" },
			context(alice),
		);
		await expect(run).rejects.toThrow(/set・remove/);
		await expect(postedRejection(run)).resolves.toBeNull();
		await expect(roster.find(bob)).resolves.toBeNull();
	});

	it("ルートの管理者を任命しようとすると、任命しなくても管理者だと伝える", async () => {
		const { users, context } = await setup();
		const roster = new D1AdminRoster({ db: fakeD1().db });
		const tool = adminTool({ users, roster, root: async () => true });
		const run = tool.run(
			{ action: "set", user_id: "<@U0BOB>" },
			context(alice),
		);
		await expect(postedRejection(run)).resolves.toMatch(/任命しなくても/);
		await expect(roster.find(bob)).resolves.toBeNull();
	});

	it("未登録の人には、先に GitHub との連携を求める", async () => {
		const { roster, context, grant } = await adminSetup();
		const run = grant("<@U0BOB>", context(mallory));
		await expect(postedRejection(run)).resolves.toMatch(
			/GitHub との連携が要ります/,
		);
		await expect(roster.find(bob)).resolves.toBeNull();
	});
});
