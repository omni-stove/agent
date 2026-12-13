import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Env } from "../../types";
import { ThreadFileError } from "../files";
import { discordPlatform } from "./discord";
import {
	chatPlatform,
	configuredPlatforms,
	PLATFORMS,
	parsePlatform,
	platformOfThread,
	platformSetup,
	threadFileDownloader,
} from "./index";
import { slackPlatform } from "./slack";
import { teamsPlatform } from "./teams";
import { missingSecrets } from "./types";

const slackEnv = {
	SLACK_BOT_TOKEN: "xoxb-test",
	SLACK_SIGNING_SECRET: "signing-secret",
} as Env;

describe("プラットフォームの表", () => {
	it("slack・teams・discord が登録されていて、PLATFORMS は表から作る", () => {
		expect(PLATFORMS).toEqual(["slack", "teams", "discord"]);
		expect(chatPlatform("slack")).toBe(slackPlatform);
		expect(chatPlatform("teams")).toBe(teamsPlatform);
		expect(chatPlatform("discord")).toBe(discordPlatform);
		for (const name of PLATFORMS) {
			expect(parsePlatform(name)).toBe(name);
		}
	});

	it.each(["unknown", "Slack", "", "toString", "__proto__"])(
		"表に無い %j は未知として扱う",
		(name) => {
			expect(chatPlatform(name)).toBeNull();
			expect(parsePlatform(name)).toBeNull();
		},
	);
});

describe("platformOfThread", () => {
	it("スレッド ID の最初のコロンまででモジュールを引く", () => {
		expect(platformOfThread("slack:C0DEV:1700000000.000100")).toBe(
			slackPlatform,
		);
		expect(platformOfThread("slack:D0DM:")).toBe(slackPlatform);
		expect(platformOfThread("teams:MTk6YWJj:aHR0cHM6Ly9leGFtcGxl")).toBe(
			teamsPlatform,
		);
		expect(platformOfThread("discord:123:456")).toBe(discordPlatform);
	});

	it.each([
		"unknown:19:abc@thread.tacv2:29:1",
		"C0DEV:1700000000.000100",
		":C0DEV:1",
		"slack",
		"",
	])("%j は表のプラットフォームのものとして読まない", (threadId) => {
		expect(platformOfThread(threadId)).toBeNull();
	});
});

describe("secret の設定", () => {
	it("すべての secret がそろったものだけを有効なプラットフォームとする", () => {
		expect(platformSetup(slackEnv)).toEqual({
			configured: ["slack"],
			partial: [],
		});
		expect(configuredPlatforms(slackEnv)).toEqual([slackPlatform]);
	});

	it("一部だけ設定されたプラットフォームは、足りない secret とともに挙げる", () => {
		const env = { SLACK_BOT_TOKEN: "xoxb-test" } as Env;
		expect(platformSetup(env)).toEqual({
			configured: [],
			partial: [{ platform: "slack", missing: ["SLACK_SIGNING_SECRET"] }],
		});
		expect(configuredPlatforms(env)).toEqual([]);
	});

	it("空白だけの値は未設定とみなし、何も設定されていなければどれも有効でも一部でもない", () => {
		expect(
			missingSecrets(slackPlatform, {
				SLACK_BOT_TOKEN: " ",
				SLACK_SIGNING_SECRET: "s",
			} as Env),
		).toEqual(["SLACK_BOT_TOKEN"]);
		expect(platformSetup({} as Env)).toEqual({ configured: [], partial: [] });
	});

	it("Teams と Discord も secret がそろえば有効にし、任意の設定が無くても足りないとはしない", () => {
		const env = {
			...slackEnv,
			TEAMS_APP_ID: "app",
			TEAMS_APP_PASSWORD: "password",
			TEAMS_APP_TENANT_ID: "tenant",
			DISCORD_BOT_TOKEN: "token",
			DISCORD_PUBLIC_KEY: "key",
			DISCORD_APPLICATION_ID: "app",
		} as Env;
		expect(platformSetup(env)).toEqual({
			configured: ["slack", "teams", "discord"],
			partial: [],
		});
		expect(configuredPlatforms(env)).toEqual([
			slackPlatform,
			teamsPlatform,
			discordPlatform,
		]);
	});

	it("Teams や Discord の secret が一部だけなら、Slack は有効のまま足りない名前を挙げる", () => {
		const env = {
			...slackEnv,
			TEAMS_APP_ID: "app",
			DISCORD_BOT_TOKEN: "token",
		} as Env;
		expect(platformSetup(env)).toEqual({
			configured: ["slack"],
			partial: [
				{
					platform: "teams",
					missing: ["TEAMS_APP_PASSWORD", "TEAMS_APP_TENANT_ID"],
				},
				{
					platform: "discord",
					missing: ["DISCORD_PUBLIC_KEY", "DISCORD_APPLICATION_ID"],
				},
			],
		});
	});

	it("Teams と Discord の任意の設定だけがあっても、有効にも一部にもしない", () => {
		const env = {
			...slackEnv,
			TEAMS_SERVICE_URL: "https://smba.trafficmanager.net/teams/",
			DISCORD_GUILD_ID: "1200000000000000000",
		} as Env;
		expect(platformSetup(env)).toEqual({ configured: ["slack"], partial: [] });
	});

	it("Teams はテナント ID が無ければ、アプリの ID と password がそろっていても無効にする", () => {
		const env = {
			...slackEnv,
			TEAMS_APP_ID: "app",
			TEAMS_APP_PASSWORD: "password",
		} as Env;
		expect(platformSetup(env)).toEqual({
			configured: ["slack"],
			partial: [{ platform: "teams", missing: ["TEAMS_APP_TENANT_ID"] }],
		});
		expect(configuredPlatforms(env)).toEqual([slackPlatform]);
	});
});

describe("threadFileDownloader", () => {
	it("表に無いプラットフォームのスレッドでは、どのファイルも理由を添えて断る", async () => {
		const downloader = threadFileDownloader(
			"unknown:19:abc@thread.tacv2:1",
			slackEnv,
			() => "ja",
		);
		const failure = downloader.download(
			{
				name: "見積.pdf",
				mimeType: "application/pdf",
				size: 10,
				url: "https://example.com/a",
			},
			{ maxBytes: 100, accept: () => true },
		);
		await expect(failure).rejects.toBeInstanceOf(ThreadFileError);
		await expect(failure).rejects.toThrow(
			"「見積.pdf」はこのチャットからは読めません",
		);
	});

	it("英語のスレッドでは、断る理由を英語で書く", async () => {
		const failure = threadFileDownloader(
			"unknown:19:abc@thread.tacv2:1",
			slackEnv,
			() => "en",
		).download(
			{
				name: "quote.pdf",
				mimeType: "application/pdf",
				size: 10,
				url: "https://example.com/a",
			},
			{ maxBytes: 100, accept: () => true },
		);
		await expect(failure).rejects.toThrow(
			`"quote.pdf" can't be read from this chat`,
		);
	});

	it("Teams のスレッドでは、チャンネルの添付は読めないと理由を添えて断る", async () => {
		const failure = threadFileDownloader(
			teamsPlatform.channelThreadId("19:abc@thread.tacv2", {}),
			slackEnv,
			() => "ja",
		).download(
			{
				name: "見積.pdf",
				mimeType: "application/pdf",
				size: 10,
				url: "https://example.sharepoint.com/a",
			},
			{ maxBytes: 100, accept: () => true },
		);
		await expect(failure).rejects.toThrow(
			"Teams のチャンネルに添付されたファイルは読めません",
		);
	});
});

describe("slackPlatform", () => {
	it("スレッド ID からチャンネルとスレッドへのリンクを作る", () => {
		expect(
			slackPlatform.parseThreadId("slack:C0DEV:1700000000.000100"),
		).toEqual({
			channel: { platform: "slack", channelId: "C0DEV" },
			url: "https://slack.com/archives/C0DEV/p1700000000000100",
		});
		expect(slackPlatform.parseThreadId("slack:C0DEV:")).toBeNull();
	});

	it("メッセージへのリンクはスレッドの中で開く", () => {
		expect(
			slackPlatform.messageLink(
				"slack:C0DEV:1700000000.000100",
				"1700000100.000001",
			),
		).toBe(
			"https://slack.com/archives/C0DEV/p1700000100000001?thread_ts=1700000000.000100&cid=C0DEV",
		);
		expect(
			slackPlatform.messageLink("slack:C0DEV:1700000000.000100", ""),
		).toBeNull();
	});

	it("メンションを書き、メンションからユーザー ID を取り出す", () => {
		expect(slackPlatform.mention("U0TARO")).toBe("<@U0TARO>");
		expect(slackPlatform.mentionedUserId("<@U0TARO>")).toBe("U0TARO");
		expect(slackPlatform.mentionedUserId("<@U0TARO|taro>")).toBe("U0TARO");
		expect(slackPlatform.mentionedUserId("U0TARO")).toBeNull();
		expect(slackPlatform.mentionedUserId("@taro")).toBeNull();
	});

	it("チャンネル直下への投稿はスレッド部分の空いた ID に出す", () => {
		expect(slackPlatform.channelThreadId("C0DEV", {})).toBe("slack:C0DEV:");
	});

	it("チャンネル直下の投稿への返信は、その投稿の ts をスレッド部分にした ID になる", () => {
		const threadId = slackPlatform.postThreadId(
			"C0DEV",
			"1700000100.000001",
			{},
		);
		expect(threadId).toBe("slack:C0DEV:1700000100.000001");
		expect(slackPlatform.parseThreadId(threadId)?.channel).toEqual({
			platform: "slack",
			channelId: "C0DEV",
		});
	});

	it("署名を確かめ、通らなければ 401 で断る", async () => {
		const body = new TextEncoder().encode('{"type":"url_verification"}');
		const timestamp = String(Math.floor(Date.now() / 1000));
		const signature = (key: string) =>
			`v0=${createHmac("sha256", key)
				.update(`v0:${timestamp}:`)
				.update(body)
				.digest("hex")}`;
		const headers = (key: string) =>
			new Headers({
				"X-Slack-Request-Timestamp": timestamp,
				"X-Slack-Signature": signature(key),
			});
		await expect(
			slackPlatform.verifyWebhook(
				{ headers: headers("signing-secret"), body },
				slackEnv,
			),
		).resolves.toEqual({ ok: true });
		await expect(
			slackPlatform.verifyWebhook(
				{ headers: headers("other"), body },
				slackEnv,
			),
		).resolves.toMatchObject({ ok: false, status: 401 });
		await expect(
			slackPlatform.verifyWebhook({ headers: new Headers(), body }, slackEnv),
		).resolves.toMatchObject({ ok: false, status: 401 });
	});

	it("ファイルのダウンローダを持つ", () => {
		expect(slackPlatform.fileDownloader(slackEnv, () => "ja")).not.toBeNull();
	});
});
