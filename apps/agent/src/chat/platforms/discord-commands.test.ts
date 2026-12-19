import { generateKeyPairSync, sign } from "node:crypto";
import { Chat, type StateAdapter } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../../types";
import { discordPlatform } from "./discord";
import { discordCommands, registerDiscordCommands } from "./discord-commands";
import { slackPlatform } from "./slack";

afterEach(() => {
	vi.unstubAllGlobals();
});

const state = {
	connect: async () => {},
	disconnect: async () => {},
	get: async () => null,
	set: async () => {},
	setIfNotExists: async () => true,
	delete: async () => {},
} as unknown as StateAdapter;

describe("registerDiscordCommands", () => {
	it("サーバーにコマンドをまとめて登録する", async () => {
		const fetcher = vi.fn<typeof fetch>(async () => Response.json([]));
		await registerDiscordCommands(
			{
				DISCORD_GUILD_ID: "12",
				DISCORD_APPLICATION_ID: "11",
				DISCORD_BOT_TOKEN: "bot",
			},
			fetcher,
		);
		const [url, init] = fetcher.mock.calls[0] ?? [];
		expect(url).toBe(
			"https://discord.com/api/v10/applications/11/guilds/12/commands",
		);
		expect(init?.method).toBe("PUT");
		expect(JSON.parse(String(init?.body))).toEqual(discordCommands());
	});

	it("内容の要るコマンドだけ、入力を必須にする", () => {
		expect(
			discordCommands()
				.filter(({ options }) => !options[0]?.required)
				.map(({ name }) => name),
		).toEqual(["prs", "imagen-template", "guide"]);
	});
});

describe("アダプターから届くコマンド", () => {
	it("Discord は本人にだけ見える考え中の表示で応え、コマンドを渡す", async () => {
		const keys = generateKeyPairSync("ed25519");
		const adapter = discordPlatform.createAdapter({
			DISCORD_BOT_TOKEN: "bot",
			DISCORD_APPLICATION_ID: "11",
			DISCORD_PUBLIC_KEY: Buffer.from(
				keys.publicKey.export({ format: "jwk" }).x ?? "",
				"base64url",
			).toString("hex"),
		} as Env);
		const chat = new Chat({
			userName: "agent",
			adapters: { discord: adapter },
			state,
			logger: "silent",
		});
		const received = vi.fn();
		chat.onSlashCommand(({ command, text, user, channel, raw }) => {
			received({ command, text, userId: user.userId, id: channel.id });
			expect((raw as { token: string }).token).toBe("tok");
		});
		const body = JSON.stringify({
			id: "1",
			type: 2,
			token: "tok",
			guild_id: "12",
			channel_id: "14",
			channel: { id: "14", type: 11, parent_id: "13" },
			member: { user: { id: "15", username: "alice" } },
			data: {
				id: "2",
				type: 1,
				name: "plan",
				options: [{ type: 3, name: "text", value: "直したい" }],
			},
		});
		const timestamp = String(Math.floor(Date.now() / 1000));
		const tasks: Promise<unknown>[] = [];
		const response = await chat.webhooks.discord(
			new Request("https://agent.example.com/webhooks/discord", {
				method: "POST",
				body,
				headers: {
					"X-Signature-Ed25519": sign(
						null,
						Buffer.from(timestamp + body),
						keys.privateKey,
					).toString("hex"),
					"X-Signature-Timestamp": timestamp,
				},
			}),
			{ waitUntil: (task) => tasks.push(task) },
		);
		expect(await response.json()).toEqual({ type: 5, data: { flags: 64 } });
		await Promise.all(tasks);
		expect(received).toHaveBeenCalledWith({
			command: "/plan",
			text: "直したい",
			userId: "15",
			id: "discord:12:13:14",
		});
	});

	it("Discord のスレッドを投稿から始める", async () => {
		const fetcher = vi.fn<typeof fetch>(async () =>
			Response.json({ id: "16", name: "t" }),
		);
		vi.stubGlobal("fetch", fetcher);
		const adapter = discordPlatform.createAdapter({
			DISCORD_BOT_TOKEN: "bot",
			DISCORD_APPLICATION_ID: "11",
			DISCORD_PUBLIC_KEY: "00".repeat(32),
		} as Env);
		await adapter.startThread?.("discord:12:13:16");
		expect(String(fetcher.mock.calls[0]?.[0])).toMatch(
			/\/channels\/13\/messages\/16\/threads$/,
		);
	});

	it("Slack のチャンネルの ID を、コマンドの場所として読む", () => {
		expect(slackPlatform.commands?.place("slack:C0DEV")).toEqual({
			channel: { platform: "slack", channelId: "C0DEV" },
			threadId: null,
		});
		expect(slackPlatform.commands?.place("slack:D0DM")).toBeNull();
	});
});
