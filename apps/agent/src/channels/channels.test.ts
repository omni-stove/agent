import { describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { GitHubError } from "../github/errors";
import type { ChannelsConfig, ChatUser, GitHubOperations } from "../types";
import { NOT_REGISTERED_REASON } from "../users/access";
import { D1UserRegistry, parseInitialUsers } from "../users/registry";
import {
	bindChannel,
	CHANNELS_FILE,
	formatChannelsConfig,
	requestChannelBinding,
} from "./binding";
import {
	ConfigChannelResolver,
	parseRepoName,
	repoForChannel,
	validateChannelsConfig,
} from "./resolver";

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
				{ platform: "teams", channelId: "C1", repo: "acme/app" },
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
});

describe("repoForChannel", () => {
	it("紐付いたチャンネルの repo を返す", () => {
		const resolver = new ConfigChannelResolver(bound);
		expect(
			repoForChannel(resolver, { platform: "slack", channelId: "C0DEV" }),
		).toEqual({ ok: true, repo: "acme/app" });
	});

	it("紐付いていなければ、紐付けを頼むよう理由を返す", () => {
		const result = repoForChannel(new ConfigChannelResolver(bound), general);
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/まだ repo に紐付いていません/);
		expect(!result.ok && result.reason).toMatch(/owner\/name/);
	});
});

describe("formatChannelsConfig / bindChannel", () => {
	it("紐付けを足すと設定ファイルに1行足される", () => {
		const before = formatChannelsConfig(bound);
		const { config, previous } = bindChannel(bound, general, "acme/web");
		const after = formatChannelsConfig(config);
		expect(previous).toBeNull();
		const beforeLines = before.split("\n");
		const afterLines = after.split("\n");
		expect(afterLines).toHaveLength(beforeLines.length + 1);
		expect(afterLines.filter((line) => !beforeLines.includes(line))).toEqual([
			'\t\t{ "platform": "slack", "channelId": "C0DEV", "repo": "acme/app" },',
			'\t\t{ "platform": "slack", "channelId": "C0GENERAL", "repo": "acme/web" }',
		]);
		expect(JSON.parse(after)).toEqual(config);
	});

	it("紐付け済みのチャンネルはその行を置き換える", () => {
		const dev = { platform: "slack", channelId: "C0DEV" } as const;
		const { config, previous } = bindChannel(bound, dev, "acme/web");
		expect(previous).toBe("acme/app");
		expect(config.channels).toEqual([{ ...dev, repo: "acme/web" }]);
	});

	it("空の設定は今のファイルと同じ形にする", () => {
		expect(formatChannelsConfig({ channels: [] })).toBe(
			'{\n\t"channels": []\n}\n',
		);
	});
});

function setup(file: string = formatChannelsConfig(bound)) {
	const { db } = fakeD1();
	const users = new D1UserRegistry({
		db,
		initialUsers: parseInitialUsers("slack:U0ALICE=alice-gh"),
	});
	const reads: unknown[] = [];
	const pulls: Parameters<GitHubOperations["openPullRequest"]>[0][] = [];
	const github = {
		readFile: async (input) => {
			reads.push(input);
			return file;
		},
		openPullRequest: async (input) => {
			pulls.push(input);
			return { number: 42, url: "https://github.com/omni-stove/agent/pull/42" };
		},
	} as Pick<GitHubOperations, "readFile" | "openPullRequest">;
	return {
		deps: {
			github: github as GitHubOperations,
			users,
			now: () => 1_700_000_000_000,
		},
		reads,
		pulls,
	};
}

describe("requestChannelBinding", () => {
	it("main の設定ファイルに1行足す PR を出し、その URL を返す", async () => {
		const { deps, reads, pulls } = setup();
		const result = await requestChannelBinding(deps, {
			actor: alice,
			channel: general,
			repo: "https://github.com/acme/web",
		});
		expect(result).toEqual({
			ok: true,
			url: "https://github.com/omni-stove/agent/pull/42",
			number: 42,
			previous: null,
		});
		expect(reads).toEqual([
			{
				repo: "omni-stove/agent",
				path: "apps/agent/config/channels.json",
				ref: "main",
			},
		]);
		expect(pulls).toHaveLength(1);
		const [pull] = pulls;
		expect(pull).toMatchObject({
			repo: CHANNELS_FILE.repo,
			base: "main",
			branch: `agent/bind-channel-slack-C0GENERAL-${(1_700_000_000_000).toString(36)}`,
			title: "チャンネル slack:C0GENERAL を acme/web に紐付ける",
			commitMessage: "チャンネル slack:C0GENERAL を acme/web に紐付ける",
		});
		expect(pull.body).toMatch(/alice-gh さんの依頼/);
		expect(pull.body).toMatch(/デプロイした後から効きます/);
		expect(pull.files).toHaveLength(1);
		const [file] = pull.files;
		expect(file.path).toBe("apps/agent/config/channels.json");
		const before = formatChannelsConfig(bound).split("\n");
		const added = file.content
			.split("\n")
			.filter((line) => !before.includes(line));
		expect(file.content.split("\n")).toHaveLength(before.length + 1);
		expect(added).toContain(
			'\t\t{ "platform": "slack", "channelId": "C0GENERAL", "repo": "acme/web" }',
		);
	});

	it("紐付け済みのチャンネルは repo を変える PR にする", async () => {
		const { deps, pulls } = setup();
		const dev = { platform: "slack", channelId: "C0DEV" } as const;
		const result = await requestChannelBinding(deps, {
			actor: alice,
			channel: dev,
			repo: "acme/web",
		});
		expect(result).toMatchObject({ ok: true, previous: "acme/app" });
		expect(pulls[0].title).toBe(
			"チャンネル slack:C0DEV の紐付けを acme/app から acme/web に変える",
		);
	});

	it("未登録の人の依頼は GitHub に触れずに断る", async () => {
		const { deps, reads, pulls } = setup();
		const result = await requestChannelBinding(deps, {
			actor: bob,
			channel: general,
			repo: "acme/web",
		});
		expect(result).toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
		expect(reads).toEqual([]);
		expect(pulls).toEqual([]);
	});

	it("repo として読めなければ PR を出さない", async () => {
		const { deps, pulls } = setup();
		const result = await requestChannelBinding(deps, {
			actor: alice,
			channel: general,
			repo: "web",
		});
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/owner\/name の形で/);
		expect(pulls).toEqual([]);
	});

	it("main で既に同じ repo に紐付いていれば PR を出さない", async () => {
		const { deps, pulls } = setup();
		const result = await requestChannelBinding(deps, {
			actor: alice,
			channel: { platform: "slack", channelId: "C0DEV" },
			repo: "acme/app",
		});
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/既に acme\/app に紐付いて/);
		expect(pulls).toEqual([]);
	});

	it("main の設定ファイルが壊れていれば PR を出さずに失敗する", async () => {
		const { deps, pulls } = setup('{"channels": [');
		await expect(
			requestChannelBinding(deps, {
				actor: alice,
				channel: general,
				repo: "acme/web",
			}),
		).rejects.toThrow(/not valid JSON/);
		expect(pulls).toEqual([]);
	});

	it("GitHub の失敗はそのまま投げる", async () => {
		const { deps } = setup();
		const reason = "PR の作成に失敗しました";
		const failure = new GitHubError("PR の作成", reason, 422, "");
		deps.github.openPullRequest = async () => {
			throw failure;
		};
		await expect(
			requestChannelBinding(deps, {
				actor: alice,
				channel: general,
				repo: "acme/web",
			}),
		).rejects.toBe(failure);
	});
});
