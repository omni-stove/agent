import { describe, expect, it } from "vitest";
import { formatChannelsConfig } from "../../channels/binding";
import { fakeD1, registerUsersIn } from "../../d1.test-helper";
import { ToolRegistry } from "../../tools";
import type { ChatUser, GitHubOperations, ToolContext } from "../../types";
import { D1UserRegistry } from "../../users/registry";
import { ToolError } from "../errors";
import { registerUserTool } from "./register-user";
import { unlinkChannelTool } from "./unlink-channel";
import { unregisterUserTool } from "./unregister-user";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };
const mallory: ChatUser = { platform: "slack", userId: "U0MALLORY" };

/** A registry where alice (`alice-gh`) and bob (`bob-gh`, registered by alice) are. */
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
	const context = (user: ChatUser) =>
		({ threadId: "slack:C0DEV:1.0", user }) as unknown as ToolContext;
	return { users, context };
}

describe("register_user", () => {
	it("登録済みの人の GitHub login を訂正し、前の login を返す", async () => {
		const { users, context } = await setup();
		const tool = registerUserTool({ users });
		const input = { user_id: "<@U0BOB>", github_login: "bob-new" };
		await expect(tool.run(input, context(alice))).resolves.toEqual({
			reply: "<@U0BOB> の GitHub のログインを bob-gh から bob-new に直しました",
			user_id: "U0BOB",
			github_login: "bob-new",
			previous_login: "bob-gh",
		});
	});
});

describe("unregister_user", () => {
	it("tool として登録でき、メンションの相手の登録を解除する", async () => {
		const { users, context } = await setup();
		const tool = unregisterUserTool({ users });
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

	it("自分自身・未登録の相手・未登録の呼び手は理由を添えて断る", async () => {
		const { users, context } = await setup();
		const tool = unregisterUserTool({ users });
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
});

describe("unlink_channel", () => {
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
		const { users, context } = await setup();
		const { github, pulls } = fakeGitHub();
		const tool = unlinkChannelTool({ github, users, channel: dev });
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
		const { users, context } = await setup();
		const { github, pulls } = fakeGitHub();
		const tool = unlinkChannelTool({ github, users, channel: general });
		const run = tool.run({}, context(alice));
		await expect(run).rejects.toBeInstanceOf(ToolError);
		await expect(run).rejects.toThrow(/どの repo にも紐付いていない/);
		expect(pulls).toEqual([]);
	});
});
