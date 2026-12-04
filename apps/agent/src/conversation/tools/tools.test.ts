import { describe, expect, it } from "vitest";
import { formatChannelsConfig } from "../../channels/binding";
import { fakeD1, registerUsersIn } from "../../d1.test-helper";
import type { Locale } from "../../i18n/locale";
import { ToolRegistry } from "../../tools";
import type { ChatUser, GitHubOperations, ToolContext } from "../../types";
import { type AdminCheck, D1AdminRoster } from "../../users/admins";
import { D1UserRegistry } from "../../users/registry";
import { ToolError } from "../errors";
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
	return { users, admins, context };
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
		const { users, admins, context } = await setup();
		const github = {
			readFile: async () => formatChannelsConfig({ channels: [] }),
			openPullRequest: async () => {
				throw new Error("no pull request should be opened");
			},
		} as unknown as GitHubOperations;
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
			linkChannelTool({ github, users, admins, channel }).run(
				{ repo: "acme/app" },
				context(bob),
			),
			unlinkChannelTool({ github, users, admins, channel }).run(
				{},
				context(bob),
			),
		];
		for (const run of runs) {
			await expect(run).rejects.toBeInstanceOf(ToolError);
			await expect(run).rejects.toThrow(/管理者/);
		}
		await expect(users.find(mallory)).resolves.toBeNull();
		await expect(users.find(alice)).resolves.not.toBeNull();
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
			await expect(run).rejects.toThrow(reason);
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
	const url = "https://github.com/omni-stove/agent/pull/7";

	function fakeGitHub() {
		const file = formatChannelsConfig({
			channels: [{ ...dev, repo: "acme/app" }],
		});
		const pulls: Parameters<GitHubOperations["openPullRequest"]>[0][] = [];
		const operations = {
			readFile: async () => file,
			openPullRequest: async (input) => {
				pulls.push(input);
				return { number: 7, url };
			},
		} as Pick<GitHubOperations, "readFile" | "openPullRequest">;
		return { github: operations as GitHubOperations, pulls };
	}

	it("tool として登録でき、紐付けを外す PR を出してその URL と元の repo を返す", async () => {
		const { users, admins, context } = await setup();
		const { github, pulls } = fakeGitHub();
		const tool = unlinkChannelTool({ github, users, admins, channel: dev });
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({ name: "unlink_channel" });
		await expect(tool.run({}, context(alice))).resolves.toEqual({
			reply: `このチャンネルと acme/app の紐付けを外す PR を開きました。merge してデプロイされると有効になります: ${url}`,
			pull_request_url: url,
			previous_repo: "acme/app",
		});
		expect(pulls).toHaveLength(1);
		expect(JSON.parse(pulls[0].files[0].content)).toEqual({ channels: [] });
	});

	it("紐付けの無いチャンネルは PR を出さずに断る", async () => {
		const { users, admins, context } = await setup();
		const { github, pulls } = fakeGitHub();
		const tool = unlinkChannelTool({ github, users, admins, channel: general });
		const run = tool.run({}, context(alice));
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(run).rejects.toThrow(/どの repo にも紐付いていない/);
		expect(pulls).toEqual([]);
	});

	it("紐付けと付け替えの PR を開いたことを伝える", async () => {
		const { users, admins, context } = await setup();
		const { github } = fakeGitHub();
		const bind = linkChannelTool({ github, users, admins, channel: general });
		const rebind = linkChannelTool({ github, users, admins, channel: dev });
		await expect(
			bind.run({ repo: "acme/web" }, context(alice)),
		).resolves.toMatchObject({
			reply: `このチャンネルの依頼の起票先を acme/web にする PR を開きました。merge してデプロイされると有効になります: ${url}`,
			previous_repo: null,
		});
		await expect(
			rebind.run({ repo: "acme/web" }, context(alice)),
		).resolves.toMatchObject({
			reply: `このチャンネルの依頼の起票先を acme/app から acme/web にする PR を開きました。merge してデプロイされると有効になります: ${url}`,
			previous_repo: "acme/app",
		});
	});

	it("英語のスレッドでは開いた PR を英語で伝え、PR は日本語のまま書く", async () => {
		const { users, admins, context } = await setup();
		const { github, pulls } = fakeGitHub();
		const bind = linkChannelTool({ github, users, admins, channel: general });
		const rebind = linkChannelTool({ github, users, admins, channel: dev });
		const unbind = unlinkChannelTool({ github, users, admins, channel: dev });
		const replies = [
			(await bind.run({ repo: "acme/web" }, context(alice, "en"))).reply,
			(await rebind.run({ repo: "acme/web" }, context(alice, "en"))).reply,
			(await unbind.run({}, context(alice, "en"))).reply,
		];
		expect(replies).toEqual([
			`Opened a pull request to file this channel's requests to acme/web. It takes effect once merged and deployed: ${url}`,
			`Opened a pull request to file this channel's requests to acme/web instead of acme/app. It takes effect once merged and deployed: ${url}`,
			`Opened a pull request to unbind this channel from acme/app. It takes effect once merged and deployed: ${url}`,
		]);
		expect(pulls.map((pull) => pull.title)).toEqual([
			"チャンネル slack:C0GENERAL を acme/web に紐付ける",
			"チャンネル slack:C0DEV の紐付けを acme/app から acme/web に変える",
			"チャンネル slack:C0DEV の acme/app への紐付けを外す",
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
			await expect(run).rejects.toThrow(/任命と解任は/);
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
			await expect(run).rejects.toThrow(reason);
		}
	});

	it("ルートの管理者を任命しようとすると、任命しなくても管理者だと伝える", async () => {
		const { users, context } = await setup();
		const roster = new D1AdminRoster({ db: fakeD1().db });
		const grant = grantAdminTool({ users, roster, root: async () => true });
		const run = grant.run({ user_id: "<@U0BOB>" }, context(alice));
		await expect(run).rejects.toThrow(/任命しなくても/);
		await expect(roster.find(bob)).resolves.toBeNull();
	});

	it("未登録の人には、先に GitHub との連携を求める", async () => {
		const { roster, context, grant } = await adminSetup();
		const run = grant.run({ user_id: "<@U0BOB>" }, context(mallory));
		await expect(run).rejects.toThrow(/GitHub との連携が要ります/);
		await expect(roster.find(bob)).resolves.toBeNull();
	});
});
