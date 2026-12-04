import { describe, expect, it } from "vitest";
import { fakeD1, registerUsersIn } from "../d1.test-helper";
import { GitHubError } from "../github/errors";
import type { ChannelsConfig, ChatUser, GitHubOperations } from "../types";
import { NOT_REGISTERED_REASON } from "../users/access";
import { D1UserRegistry } from "../users/registry";
import {
	bindChannel,
	CHANNELS_FILE,
	formatChannelsConfig,
	requestChannelBinding,
	requestChannelUnbinding,
	unbindChannel,
} from "./binding";
import { channelLocale } from "./locale";
import {
	ConfigChannelResolver,
	parseRepoName,
	repoForChannel,
	validateChannelsConfig,
} from "./resolver";
import { sentryProjectFor } from "./sentry";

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
			reason: `This channel is not bound to a repo yet. When one of the agent's admins asks "Use owner/name for this channel", I will open a pull request to bind it.`,
		});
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

	it("ほかの紐付けの sentry は同じ行に書き残す", () => {
		const withSentry: ChannelsConfig = {
			channels: [
				{
					platform: "slack",
					channelId: "C0DEV",
					repo: "acme/app",
					sentry: { org: "acme", project: "app" },
				},
			],
		};
		const { config } = bindChannel(withSentry, general, "acme/web");
		const text = formatChannelsConfig(config);
		expect(text.split("\n")).toContain(
			'\t\t{ "platform": "slack", "channelId": "C0DEV", "repo": "acme/app", "sentry": { "org": "acme", "project": "app" } },',
		);
		expect(JSON.parse(text)).toEqual(config);
	});

	it("紐付け済みのチャンネルはその行を置き換える", () => {
		const dev = { platform: "slack", channelId: "C0DEV" } as const;
		const { config, previous } = bindChannel(bound, dev, "acme/web");
		expect(previous).toBe("acme/app");
		expect(config.channels).toEqual([{ ...dev, repo: "acme/web" }]);
	});

	it("locale は同じ行に書き、付け替えても残す", () => {
		const dev = { platform: "slack", channelId: "C0DEV" } as const;
		const english: ChannelsConfig = {
			channels: [{ ...dev, repo: "acme/app", locale: "en" }],
		};
		const { config } = bindChannel(english, dev, "acme/web");
		expect(config.channels).toEqual([
			{ ...dev, repo: "acme/web", locale: "en" },
		]);
		const text = formatChannelsConfig(config);
		expect(text.split("\n")).toContain(
			'\t\t{ "platform": "slack", "channelId": "C0DEV", "repo": "acme/web", "locale": "en" }',
		);
		expect(validateChannelsConfig(JSON.parse(text))).toEqual(config);
	});

	it("空の設定も括弧を別の行に置き、最初の紐付けが1行の追加になる", () => {
		const empty = formatChannelsConfig({ channels: [] });
		expect(empty).toBe('{\n\t"channels": [\n\t]\n}\n');
		expect(JSON.parse(empty)).toEqual({ channels: [] });
		const { config } = bindChannel({ channels: [] }, general, "acme/web");
		const added = removedLines(
			formatChannelsConfig(config).split("\n"),
			empty.split("\n"),
		);
		expect(added).toEqual([
			'\t\t{ "platform": "slack", "channelId": "C0GENERAL", "repo": "acme/web" }',
		]);
	});
});

/** The lines of `before` that `after` no longer has, keeping their order (a line-based diff's deletions). */
function removedLines(before: string[], after: string[]): string[] {
	const removed: string[] = [];
	let at = 0;
	for (const line of before) {
		if (after[at] === line) {
			at++;
		} else {
			removed.push(line);
		}
	}
	expect(at).toBe(after.length);
	return removed;
}

describe("unbindChannel", () => {
	const three: ChannelsConfig = {
		channels: [
			{ platform: "slack", channelId: "C0DEV", repo: "acme/app" },
			{ platform: "slack", channelId: "C0GENERAL", repo: "acme/web" },
			{ platform: "slack", channelId: "C0OPS", repo: "acme/ops" },
		],
	};

	it("そのチャンネルの紐付けだけを外し、ほかは順に残す", () => {
		const { config, previous } = unbindChannel(three, general);
		expect(previous).toBe("acme/web");
		const ids = config.channels.map((b) => b.channelId);
		expect(ids).toEqual(["C0DEV", "C0OPS"]);
		expect(three.channels).toHaveLength(3);
	});

	const dev = { platform: "slack", channelId: "C0DEV" } as const;
	const cases = [
		{ name: "途中", before: three, channel: general },
		{ name: "唯一", before: bound, channel: dev },
	];
	it.each(cases)("$name の紐付けを外すとその1行が消えるだけ", (each) => {
		const { config } = unbindChannel(each.before, each.channel);
		const removed = removedLines(
			formatChannelsConfig(each.before).split("\n"),
			formatChannelsConfig(config).split("\n"),
		);
		expect(removed).toHaveLength(1);
		expect(removed[0]).toContain(`"channelId": "${each.channel.channelId}"`);
	});

	it("紐付いていないチャンネルなら何も変えず null を返す", () => {
		expect(unbindChannel(bound, general)).toEqual({
			config: bound,
			previous: null,
		});
	});

	it("bindChannel で足した紐付けを外すと元に戻る", () => {
		const { config } = bindChannel(bound, general, "acme/web");
		expect(unbindChannel(config, general).config).toEqual(bound);
	});
});

function setup(file: string = formatChannelsConfig(bound)) {
	const { db, sqlite } = fakeD1();
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: "U0ALICE", githubLogin: "alice-gh" },
	]);
	const users = new D1UserRegistry({ db });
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
			admins: async (user: ChatUser) => user.userId === "U0ALICE",
			now: () => 1_700_000_000_000,
		},
		reads,
		pulls,
	};
}

describe("requestChannelBinding", () => {
	it("main の設定ファイルに1行足す PR を出し、その URL を返す", async () => {
		const { deps, reads, pulls } = setup();
		const result = await requestChannelBinding(
			deps,
			{ actor: alice, channel: general, repo: "https://github.com/acme/web" },
			"ja",
		);
		expect(result).toEqual({
			ok: true,
			url: "https://github.com/omni-stove/agent/pull/42",
			number: 42,
			repo: "acme/web",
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
		const result = await requestChannelBinding(
			deps,
			{ actor: alice, channel: dev, repo: "acme/web" },
			"ja",
		);
		expect(result).toMatchObject({ ok: true, previous: "acme/app" });
		expect(pulls[0].title).toBe(
			"チャンネル slack:C0DEV の紐付けを acme/app から acme/web に変える",
		);
	});

	it("未登録の人の依頼は GitHub に触れずに断る", async () => {
		const { deps, reads, pulls } = setup();
		const result = await requestChannelBinding(
			deps,
			{ actor: bob, channel: general, repo: "acme/web" },
			"ja",
		);
		expect(result).toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
		expect(reads).toEqual([]);
		expect(pulls).toEqual([]);
	});

	it("管理者でない登録済みの人の依頼は GitHub に触れずに断る", async () => {
		const { deps, reads, pulls } = setup();
		await deps.users.register({
			user: bob,
			githubLogin: "bob-gh",
			registeredBy: alice,
		});
		const bound = await requestChannelBinding(
			deps,
			{ actor: bob, channel: general, repo: "acme/web" },
			"ja",
		);
		expect(!bound.ok && bound.reason).toMatch(/管理者/);
		const unbound = await requestChannelUnbinding(
			deps,
			{ actor: bob, channel: { platform: "slack", channelId: "C0DEV" } },
			"ja",
		);
		expect(!unbound.ok && unbound.reason).toMatch(/管理者/);
		expect(reads).toEqual([]);
		expect(pulls).toEqual([]);
	});

	it("repo として読めなければ PR を出さない", async () => {
		const { deps, pulls } = setup();
		const result = await requestChannelBinding(
			deps,
			{ actor: alice, channel: general, repo: "web" },
			"ja",
		);
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/owner\/name の形で/);
		expect(pulls).toEqual([]);
	});

	it("main で既に同じ repo に紐付いていれば PR を出さない", async () => {
		const { deps, pulls } = setup();
		const result = await requestChannelBinding(
			deps,
			{
				actor: alice,
				channel: { platform: "slack", channelId: "C0DEV" },
				repo: "acme/app",
			},
			"ja",
		);
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/既に acme\/app に紐付いて/);
		expect(pulls).toEqual([]);
	});

	it("英語のスレッドでは断る理由を英語で返し、PR は日本語のまま書く", async () => {
		const { deps, pulls } = setup();
		const dev = { platform: "slack", channelId: "C0DEV" } as const;
		const reasons = await Promise.all([
			requestChannelBinding(
				deps,
				{ actor: alice, channel: general, repo: "web" },
				"en",
			),
			requestChannelBinding(
				deps,
				{ actor: alice, channel: dev, repo: "acme/app" },
				"en",
			),
		]);
		expect(reasons.map((result) => !result.ok && result.reason)).toEqual([
			'"web" could not be read as a repo. Please give it as owner/name.',
			"This channel is already bound to acme/app in the config file. If that is not in effect yet, it will be after the next deploy.",
		]);
		expect(pulls).toEqual([]);

		await requestChannelBinding(
			deps,
			{ actor: alice, channel: general, repo: "acme/web" },
			"en",
		);
		expect(pulls[0].title).toBe(
			"チャンネル slack:C0GENERAL を acme/web に紐付ける",
		);
		expect(pulls[0].body).toMatch(/alice-gh さんの依頼/);
	});

	it("main の設定ファイルが壊れていれば PR を出さずに失敗する", async () => {
		const { deps, pulls } = setup('{"channels": [');
		await expect(
			requestChannelBinding(
				deps,
				{ actor: alice, channel: general, repo: "acme/web" },
				"ja",
			),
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
			requestChannelBinding(
				deps,
				{ actor: alice, channel: general, repo: "acme/web" },
				"ja",
			),
		).rejects.toBe(failure);
	});
});

describe("requestChannelUnbinding", () => {
	const twoBound: ChannelsConfig = {
		channels: [
			{ platform: "slack", channelId: "C0DEV", repo: "acme/app" },
			{ platform: "slack", channelId: "C0GENERAL", repo: "acme/web" },
		],
	};

	it("main の設定ファイルからそのチャンネルの1行だけを消す PR を出し、その URL を返す", async () => {
		const before = formatChannelsConfig(twoBound);
		const { deps, reads, pulls } = setup(before);
		const dev = { platform: "slack", channelId: "C0DEV" } as const;
		const result = await requestChannelUnbinding(
			deps,
			{ actor: alice, channel: dev },
			"ja",
		);
		expect(result).toEqual({
			ok: true,
			url: "https://github.com/omni-stove/agent/pull/42",
			number: 42,
			previous: "acme/app",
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
			branch: `agent/unbind-channel-slack-C0DEV-${(1_700_000_000_000).toString(36)}`,
			title: "チャンネル slack:C0DEV の acme/app への紐付けを外す",
			commitMessage: "チャンネル slack:C0DEV の acme/app への紐付けを外す",
		});
		expect(pull.body).toMatch(/alice-gh さんの依頼/);
		expect(pull.body).toMatch(/デプロイした後から効きます/);
		expect(pull.files).toHaveLength(1);
		const [file] = pull.files;
		expect(file.path).toBe("apps/agent/config/channels.json");
		const after = file.content.split("\n");
		expect(removedLines(before.split("\n"), after)).toEqual([
			'\t\t{ "platform": "slack", "channelId": "C0DEV", "repo": "acme/app" },',
		]);
	});

	it("紐付いていないチャンネルは PR を出さずに断る", async () => {
		const { deps, pulls } = setup();
		const result = await requestChannelUnbinding(
			deps,
			{ actor: alice, channel: general },
			"ja",
		);
		expect(result).toMatchObject({ ok: false });
		expect(!result.ok && result.reason).toMatch(/どの repo にも紐付いていない/);
		expect(pulls).toEqual([]);
	});

	it("英語のスレッドでは外す紐付けが無いことを英語で返す", async () => {
		const { deps, pulls } = setup();
		const result = await requestChannelUnbinding(
			deps,
			{ actor: alice, channel: general },
			"en",
		);
		expect(result).toEqual({
			ok: false,
			reason:
				"This channel is not bound to any repo in the config file, so there is no binding to remove. If a pull request removing it has been merged, it will be removed after the next deploy.",
		});
		expect(pulls).toEqual([]);
	});

	it("未登録の人の依頼は GitHub に触れずに断る", async () => {
		const { deps, reads, pulls } = setup();
		const result = await requestChannelUnbinding(
			deps,
			{ actor: bob, channel: { platform: "slack", channelId: "C0DEV" } },
			"ja",
		);
		expect(result).toEqual({ ok: false, reason: NOT_REGISTERED_REASON });
		expect(reads).toEqual([]);
		expect(pulls).toEqual([]);
	});

	it("main の設定ファイルが壊れていれば PR を出さずに失敗する", async () => {
		const { deps, pulls } = setup('{"channels": [');
		await expect(
			requestChannelUnbinding(
				deps,
				{ actor: alice, channel: { platform: "slack", channelId: "C0DEV" } },
				"ja",
			),
		).rejects.toThrow(/not valid JSON/);
		expect(pulls).toEqual([]);
	});
});
