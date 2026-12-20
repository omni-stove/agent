import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import type { ChatUser, ToolContext } from "../../types";
import { D1WebPageStore } from "../../web-pages/store";
import type { MessagesClient } from "../conversation";
import { ToolError, toolErrorMessage } from "../errors";
import { type WebPageBucket, webPageTool } from "./web-page";

const ORIGIN = "https://pages.example.com";
const ID = "AAAAAAAAAAAAAAAAAAAAAAAA";
const author: ChatUser = { platform: "slack", userId: "U_AUTHOR" };
const admin: ChatUser = { platform: "slack", userId: "U_ADMIN" };
const stranger: ChatUser = { platform: "slack", userId: "U_OTHER" };

function contextOf(user: ChatUser, threadId = "slack:C1:1.0"): ToolContext {
	return {
		timeZone: "Asia/Tokyo",
		locale: "ja",
		user,
		threadId,
	} as unknown as ToolContext;
}

function page(body: string): string {
	return `<!DOCTYPE html>\n<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title><style>body{margin:0}</style></head><body>${body}</body></html>`;
}

function response(
	text: string,
	stopReason: Anthropic.Messages.StopReason = "end_turn",
): Anthropic.Messages.Message {
	return {
		content: [{ type: "text", text, citations: null }],
		stop_reason: stopReason,
		usage: { input_tokens: 10, output_tokens: 20 },
	} as unknown as Anthropic.Messages.Message;
}

function fakeBucket() {
	const objects = new Map<string, string>();
	const bucket: WebPageBucket = {
		put: async (key, value) => {
			objects.set(key, value);
		},
		get: async (key) => {
			const value = objects.get(key);
			return value === undefined ? null : { text: async () => value };
		},
		delete: async (key) => {
			objects.delete(key);
		},
	};
	return { bucket, objects };
}

function setup(answers: Anthropic.Messages.Message[]) {
	const { db, sqlite } = fakeD1();
	const { bucket, objects } = fakeBucket();
	const prompts: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
	const create: MessagesClient["create"] = async (params) => {
		prompts.push(params);
		const next = answers.shift();
		if (next === undefined) {
			throw new Error("no more answers");
		}
		return next;
	};
	const onResponse = vi.fn();
	let ids = 0;
	const tool = webPageTool({
		pages: new D1WebPageStore(db, () => 1000),
		bucket,
		writer: { messages: { create }, onResponse },
		admins: async (user) => user.userId === admin.userId,
		origin: `${ORIGIN}/`,
		newId: () => `${ID.slice(0, -1)}${ids++}`,
	});
	return { tool, objects, prompts, onResponse, sqlite };
}

async function publish(tool: ReturnType<typeof setup>["tool"]) {
	return tool.run(
		{ operation: "publish", title: "週次の数字", content: "売上 120 万円" },
		contextOf(author),
	);
}

async function told(promise: Promise<unknown>) {
	const error = await promise.catch((thrown: unknown) => thrown);
	expect(error).toBeInstanceOf(ToolError);
	return toolErrorMessage(error, "ja");
}

describe("web_page", () => {
	it("publish は書かせた HTML を R2 に置き、社内の誰でも見られる URL を返して、使ったトークンを数えさせる", async () => {
		const { tool, objects, prompts, onResponse } = setup([
			response(page("<h1>週次の数字</h1><p>売上 120 万円</p>")),
		]);

		const output = await publish(tool);

		const url = `${ORIGIN}/${ID.slice(0, -1)}0`;
		expect(output.pages).toEqual([
			{ id: `${ID.slice(0, -1)}0`, title: "週次の数字", url },
		]);
		expect(output.reply).toContain(url);
		expect(output.reply).toContain("社内の人なら誰でも見られます");
		expect(objects.get(`pages/${ID.slice(0, -1)}0.html`)).toContain(
			"売上 120 万円",
		);
		expect(prompts[0]?.model).toBe("claude-sonnet-5-5");
		expect(JSON.stringify(prompts[0]?.messages)).toContain("売上 120 万円");
		expect(onResponse).toHaveBeenCalledTimes(1);
	});

	it("途中で切れた HTML は公開せず、記録も残さない", async () => {
		for (const cut of [
			response(page("<p>長い表</p>").slice(0, 60), "max_tokens"),
			response(page("<p>長い表</p>").replace("</html>", "")),
		]) {
			const { tool, objects, sqlite, onResponse } = setup([cut]);

			expect((await told(publish(tool))).message).toContain("途中で切れた");
			expect(objects.size).toBe(0);
			expect(sqlite.prepare("SELECT * FROM web_pages").all()).toEqual([]);
			expect(onResponse).toHaveBeenCalledTimes(1);
		}
	});

	it("外のファイルを読み込む HTML は公開しない", async () => {
		const { tool, objects } = setup([
			response(page('<script src="https://cdn.example.com/x.js"></script>')),
		]);

		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		expect((await told(publish(tool))).message).toContain("外のファイル");
		expect(objects.size).toBe(0);
		warn.mockRestore();
	});

	it("update は今の HTML と直したい点を渡して書き直し、URL を変えない", async () => {
		const { tool, objects, prompts } = setup([
			response(page("<p>売上 120 万円</p>")),
			response(page("<p>売上 130 万円</p>")),
		]);
		const [published] = (await publish(tool)).pages;

		const output = await tool.run(
			{
				operation: "update",
				page: published?.url,
				changes: "売上を 130 万円に",
			},
			contextOf(author),
		);

		expect(output.pages).toEqual([published]);
		expect(output.reply).toContain(published?.url);
		expect(objects.size).toBe(1);
		expect(objects.get(`pages/${published?.id}.html`)).toContain("130 万円");
		const sent = JSON.stringify(prompts[1]?.messages);
		expect(sent).toContain("売上 120 万円");
		expect(sent).toContain("売上を 130 万円に");
	});

	it("作った人でも管理者でもない人は、直せず下げられない", async () => {
		const { tool, objects, prompts } = setup([
			response(page("<p>売上 120 万円</p>")),
		]);
		const [published] = (await publish(tool)).pages;

		for (const input of [
			{ operation: "update" as const, page: published?.id, changes: "消して" },
			{ operation: "withdraw" as const, page: published?.url },
		]) {
			expect(await told(tool.run(input, contextOf(stranger)))).toEqual({
				message:
					"このページを直したり取り下げたりできるのは、作った人と agent の管理者だけです",
				expected: true,
				final: true,
			});
		}
		expect(prompts).toHaveLength(1);
		expect(objects.get(`pages/${published?.id}.html`)).toContain("120 万円");
	});

	it("withdraw は管理者もでき、R2 から消して一覧からも外す", async () => {
		const { tool, objects, sqlite } = setup([
			response(page("<p>売上 120 万円</p>")),
		]);
		const [published] = (await publish(tool)).pages;

		const output = await tool.run(
			{ operation: "withdraw", page: published?.url },
			contextOf(admin),
		);

		expect(output.reply).toContain("取り下げました");
		expect(objects.size).toBe(0);
		expect(sqlite.prepare("SELECT withdrawn_at FROM web_pages").all()).toEqual([
			{ withdrawn_at: 1000 },
		]);
		expect(
			(await tool.run({ operation: "list" }, contextOf(author))).pages,
		).toEqual([]);
		expect(
			(
				await told(
					tool.run(
						{ operation: "update", page: published?.url, changes: "戻して" },
						contextOf(author),
					),
				)
			).message,
		).toContain("公開中のページはありません");
	});

	it("list はそのスレッドで作ったものだけを返す", async () => {
		const { tool } = setup([
			response(page("<p>a</p>")),
			response(page("<p>b</p>")),
		]);
		const [here] = (await publish(tool)).pages;
		await tool.run(
			{ operation: "publish", title: "別", content: "b" },
			contextOf(author, "slack:C2:2.0"),
		);

		const output = await tool.run({ operation: "list" }, contextOf(stranger));

		expect(output.pages).toEqual([here]);
	});
});
