import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../types";
import { GATEWAY_TOKEN_HEADER } from "../discord-signature";
import { ThreadFileError } from "../files";
import { discordPlatform } from "./discord";
import { missingSecrets } from "./types";

const keys = generateKeyPairSync("ed25519");
const PUBLIC_KEY = Buffer.from(
	keys.publicKey.export({ format: "jwk" }).x ?? "",
	"base64url",
).toString("hex");

const env = {
	DISCORD_BOT_TOKEN: "bot-token",
	DISCORD_PUBLIC_KEY: PUBLIC_KEY,
	DISCORD_APPLICATION_ID: "1100000000000000000",
	DISCORD_GUILD_ID: "1200000000000000000",
} as Env;

const THREAD =
	"discord:1200000000000000000:1300000000000000000:1400000000000000000";

function signed(
	body: string,
	options: { timestamp?: string; key?: typeof keys.privateKey } = {},
): { headers: Headers; body: Uint8Array } {
	const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
	const signature = sign(
		null,
		Buffer.from(timestamp + body),
		options.key ?? keys.privateKey,
	).toString("hex");
	return {
		headers: new Headers({
			"X-Signature-Ed25519": signature,
			"X-Signature-Timestamp": timestamp,
		}),
		body: new TextEncoder().encode(body),
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("discordPlatform", () => {
	it("必須の secret は bot token・公開鍵・アプリケーション ID の3つで、ギルド ID は含まない", () => {
		expect(discordPlatform.secrets).toEqual([
			"DISCORD_BOT_TOKEN",
			"DISCORD_PUBLIC_KEY",
			"DISCORD_APPLICATION_ID",
		]);
		expect(
			missingSecrets(discordPlatform, {
				...env,
				DISCORD_GUILD_ID: undefined,
			} as Env),
		).toEqual([]);
	});

	it("メンションから作ったスレッドの ID から、親チャンネルと最初の投稿へのリンクを作る", () => {
		expect(discordPlatform.parseThreadId(THREAD)).toEqual({
			channel: { platform: "discord", channelId: "1300000000000000000" },
			url: "https://discord.com/channels/1200000000000000000/1300000000000000000/1400000000000000000",
		});
	});

	it("スレッドの外の ID はチャンネルへのリンクにし、DM はギルドの代わりに @me で開く", () => {
		expect(
			discordPlatform.parseThreadId(
				"discord:1200000000000000000:1300000000000000000",
			),
		).toEqual({
			channel: { platform: "discord", channelId: "1300000000000000000" },
			url: "https://discord.com/channels/1200000000000000000/1300000000000000000",
		});
		expect(
			discordPlatform.parseThreadId("discord:@me:1500000000000000000"),
		).toEqual({
			channel: { platform: "discord", channelId: "1500000000000000000" },
			url: "https://discord.com/channels/@me/1500000000000000000",
		});
	});

	it.each([
		"slack:C0DEV:1700000000.000100",
		"discord:1200000000000000000",
		"discord:1:2:3:4",
		"discord::2:3",
		"",
	])("%j は Discord のスレッド ID として読まない", (threadId) => {
		expect(discordPlatform.parseThreadId(threadId)).toBeNull();
		expect(discordPlatform.messageLink(threadId, "1")).toBeNull();
	});

	it("スレッドの中のメッセージへのリンクは、スレッドをチャンネルとして指す", () => {
		expect(discordPlatform.messageLink(THREAD, "1600000000000000000")).toBe(
			"https://discord.com/channels/1200000000000000000/1400000000000000000/1600000000000000000",
		);
		expect(
			discordPlatform.messageLink(
				"discord:1200000000000000000:1300000000000000000",
				"1600000000000000000",
			),
		).toBe(
			"https://discord.com/channels/1200000000000000000/1300000000000000000/1600000000000000000",
		);
		expect(discordPlatform.messageLink(THREAD, "")).toBeNull();
	});

	it("メンションを <@id> で書き、<@id> と <@!id> からユーザー ID を取り出す", () => {
		expect(discordPlatform.mention("1700000000000000000")).toBe(
			"<@1700000000000000000>",
		);
		expect(discordPlatform.mentionedUserId("<@1700000000000000000>")).toBe(
			"1700000000000000000",
		);
		expect(discordPlatform.mentionedUserId("<@!1700000000000000000>")).toBe(
			"1700000000000000000",
		);
		expect(
			discordPlatform.mentionedUserId("<@&1700000000000000000>"),
		).toBeNull();
		expect(
			discordPlatform.mentionedUserId("<#1700000000000000000>"),
		).toBeNull();
		expect(discordPlatform.mentionedUserId("1700000000000000000")).toBeNull();
		expect(discordPlatform.mentionedUserId("@taro")).toBeNull();
	});

	it("先頭のメンションだけを除き、後ろのメンションは残す", () => {
		expect(
			discordPlatform.stripLeadingMention(
				"<@1100000000000000000> <@1700000000000000000> を登録して",
			),
		).toBe("<@1700000000000000000> を登録して");
		expect(
			discordPlatform.stripLeadingMention("<@!1100000000000000000>  状況は？"),
		).toBe("状況は？");
		expect(discordPlatform.stripLeadingMention("@agent 状況は？")).toBe(
			"状況は？",
		);
		expect(discordPlatform.stripLeadingMention("状況は？")).toBe("状況は？");
	});

	it("チャンネル直下への投稿は DISCORD_GUILD_ID のギルドで ID を作り、無ければ断る", () => {
		expect(discordPlatform.channelThreadId("1300000000000000000", env)).toBe(
			"discord:1200000000000000000:1300000000000000000",
		);
		expect(() =>
			discordPlatform.channelThreadId("1300000000000000000", {
				...env,
				DISCORD_GUILD_ID: " ",
			} as Env),
		).toThrow(/DISCORD_GUILD_ID/);
	});

	it("チャンネル直下の投稿への返信は、その投稿の ID のスレッドになる", () => {
		expect(
			discordPlatform.postThreadId(
				"1300000000000000000",
				"1400000000000000000",
				env,
			),
		).toBe(
			"discord:1200000000000000000:1300000000000000000:1400000000000000000",
		);
	});
});

describe("discordPlatform.verifyWebhook", () => {
	it("公開鍵で署名が確かめられる Interactions は通す", async () => {
		expect(
			await discordPlatform.verifyWebhook(signed('{"type":1}'), env),
		).toEqual({ ok: true });
	});

	it("署名の無いもの、別の鍵のもの、本文を書き換えたもの、古いものは 401 で断る", async () => {
		const other = generateKeyPairSync("ed25519").privateKey;
		const tampered = signed('{"type":1}');
		tampered.body = new TextEncoder().encode('{"type":2}');
		const stale = signed('{"type":1}', {
			timestamp: String(Math.floor(Date.now() / 1000) - 10 * 60),
		});
		for (const request of [
			{ headers: new Headers(), body: new TextEncoder().encode("{}") },
			signed('{"type":1}', { key: other }),
			tampered,
			stale,
		]) {
			expect(await discordPlatform.verifyWebhook(request, env)).toEqual({
				ok: false,
				status: 401,
				error: "missing or invalid X-Signature-Ed25519",
			});
		}
	});

	it("公開鍵が鍵の形をしていなければ、どの署名も通さない", async () => {
		expect(
			await discordPlatform.verifyWebhook(signed('{"type":1}'), {
				...env,
				DISCORD_PUBLIC_KEY: "not-a-key",
			} as Env),
		).toMatchObject({ ok: false, status: 401 });
	});

	it("Gateway から転送されたイベントは、bot token が一致するときだけ通す", async () => {
		const body = new TextEncoder().encode('{"type":"GATEWAY_MESSAGE_CREATE"}');
		expect(
			await discordPlatform.verifyWebhook(
				{ headers: new Headers({ [GATEWAY_TOKEN_HEADER]: "bot-token" }), body },
				env,
			),
		).toEqual({ ok: true });
		for (const token of ["other-token", ""]) {
			expect(
				await discordPlatform.verifyWebhook(
					{ headers: new Headers({ [GATEWAY_TOKEN_HEADER]: token }), body },
					env,
				),
			).toEqual({
				ok: false,
				status: 401,
				error: `invalid ${GATEWAY_TOKEN_HEADER}`,
			});
		}
	});
});

describe("discordPlatform.fileDownloader", () => {
	it.each([
		"https://example.com/attachments/1/2/receipt.png",
		"http://cdn.discordapp.com/attachments/1/2/receipt.png",
		"https://cdn.discordapp.com.evil.example/attachments/1/2/receipt.png",
		"https://user:pass@cdn.discordapp.com/attachments/1/2/receipt.png",
		"https://files.slack.com/files-pri/T1-F1/receipt.png",
	])("Discord の CDN 以外の URL (%s) は取りに行かずに断る", async (url) => {
		const fetcher = vi.spyOn(globalThis, "fetch");
		const failure = discordPlatform
			.fileDownloader(env, () => "ja")
			?.download(
				{ name: "receipt.png", mimeType: "image/png", size: 4, url },
				{ maxBytes: 100, accept: () => true },
			);
		await expect(failure).rejects.toBeInstanceOf(ThreadFileError);
		await expect(failure).rejects.toMatchObject({ kind: "unsupported_url" });
		expect(fetcher).not.toHaveBeenCalled();
	});
});
