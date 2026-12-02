import { describe, expect, it } from "vitest";
import type { SlackThread } from "../../references/slack";
import type { ChatUser, ToolContext } from "../../types";
import { readSlackThreadTool } from "./read-slack-thread";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const context = {
	user: alice,
	files: [],
	locale: "ja",
} as unknown as ToolContext;
const link = "https://acme.slack.com/archives/C0OPS/p1700000000000200";

function toolOver(thread: SlackThread) {
	const reads: { url: string; user: ChatUser }[] = [];
	const tool = readSlackThreadTool({
		reader: {
			async readThread(url, user) {
				reads.push({ url, user });
				return thread;
			},
		},
	});
	return { tool, reads };
}

describe("read_slack_thread", () => {
	it("依頼した人の権限で読み、リンク先の投稿に linked を付ける", async () => {
		const { tool, reads } = toolOver({
			channel: { id: "C0OPS", name: "ops" },
			threadTs: "1700000000.000200",
			linkedTs: "1700000001.000000",
			messages: [
				{ ts: "1700000000.000200", user: "U0BOB", text: "ログインが落ちる" },
				{ ts: "1700000001.000000", bot_id: "B0BOT", text: "調べます" },
			],
			truncated: false,
		});

		const output = await tool.run({ url: ` ${link} ` }, context);

		expect(reads).toEqual([{ url: link, user: alice }]);
		expect(output).toEqual({
			channel: { id: "C0OPS", name: "ops" },
			messages: [
				{ ts: "1700000000.000200", user: "U0BOB", text: "ログインが落ちる" },
				{
					ts: "1700000001.000000",
					user: "B0BOT",
					text: "調べます",
					linked: true,
				},
			],
			truncated: false,
		});
	});

	it("長いスレッドは先頭 100 件で切り、リンク先の投稿はその後に足す", async () => {
		const messages = Array.from({ length: 150 }, (_, index) => ({
			ts: `1700000000.${String(index).padStart(6, "0")}`,
			user: "U0BOB",
			text: `投稿 ${index}`,
		}));
		const { tool } = toolOver({
			channel: { id: "C0OPS", name: "ops" },
			threadTs: messages[0].ts,
			linkedTs: messages[120].ts,
			messages,
			truncated: false,
		});

		const output = await tool.run({ url: link }, context);

		expect(output.messages).toHaveLength(101);
		expect(output.messages[100]).toMatchObject({
			text: "投稿 120",
			linked: true,
		});
		expect(output.truncated).toBe(true);
	});

	it("空のリンクは断る", async () => {
		const { tool } = toolOver({
			channel: { id: "C0OPS", name: null },
			threadTs: "1",
			linkedTs: "1",
			messages: [],
			truncated: false,
		});
		await expect(tool.run({ url: " " }, context)).rejects.toThrow(
			"Slack のリンクが空です",
		);
		await expect(
			tool.run({ url: " " }, { ...context, locale: "en" }),
		).rejects.toThrow("The Slack link is empty");
	});
});
