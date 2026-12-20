import { describe, expect, it } from "vitest";
import type { Locale } from "../../i18n/locale";
import { NotionApiPageWriter } from "../../notion/writer";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { notionPageTool } from "./notion-page";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const parentUuid = "01234567-89ab-cdef-0123-456789abcdef";
const parentUrl =
	"https://www.notion.so/acme/Spec-0123456789abcdef0123456789abcdef";
const pageUuid = "11111111-1111-1111-1111-111111111111";
const pageUrl =
	"https://www.notion.so/acme/Notes-11111111111111111111111111111111";
const newUuid = "fedcba98-7654-3210-fedc-ba9876543210";
const newUrl = "https://www.notion.so/acme/fedcba9876543210fedcba9876543210";

interface Call {
	route: string;
	body?: { children?: { paragraph?: { rich_text?: unknown[] } }[] };
}

/** The tool with a real writer on a fake Notion API where `parentUrl` and `pageUrl` are shared pages. */
function setup(locale: Locale = "ja") {
	const calls: Call[] = [];
	const handlers: Record<string, () => unknown> = {
		[`GET pages/${parentUuid}`]: () => ({ object: "page", id: parentUuid }),
		"POST pages": () => ({ object: "page", id: newUuid, url: newUrl }),
		[`GET pages/${pageUuid}`]: () => ({
			object: "page",
			id: pageUuid,
			url: pageUrl,
			properties: {
				title: { type: "title", title: [{ plain_text: "定例メモ" }] },
			},
		}),
		[`PATCH blocks/${pageUuid}/children`]: () => ({
			object: "list",
			results: [],
		}),
	};
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const route = `${init?.method ?? "GET"} ${new URL(String(input)).pathname.replace("/v1/", "")}`;
		calls.push({
			route,
			body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
		});
		const answer = handlers[route]?.() ?? {
			object: "error",
			status: 404,
			code: "object_not_found",
		};
		const status =
			(answer as { object?: string }).object === "error"
				? (answer as { status: number }).status
				: 200;
		return Response.json(answer, { status });
	}) as typeof fetch;
	const tool = notionPageTool({
		writer: new NotionApiPageWriter({
			token: "ntn_test",
			fetch: fetcher,
			locale: () => locale,
		}),
	});
	const context = {
		threadId: "slack:C0DEV:1700000000.000100",
		user: alice,
		locale,
		timeZone: "Asia/Tokyo",
	} as unknown as ToolContext;
	return { tool, calls, context };
}

/** The text of the first block written, which is the origin line. */
function originLine(call: Call | undefined): string {
	const items = (call?.body?.children?.[0]?.paragraph?.rich_text ?? []) as {
		text: { content: string; link?: { url: string } };
	}[];
	return items
		.map(({ text }) =>
			text.link === undefined
				? text.content
				: `[${text.content}](${text.link.url})`,
		)
		.join("");
}

describe("notion_page", () => {
	it("operation と markdown を必須にした tool として登録できる", () => {
		const { tool } = setup();
		const [definition] = new ToolRegistry().register(tool).definitions();

		expect(definition).toMatchObject({
			name: "notion_page",
			input_schema: {
				type: "object",
				required: ["operation", "markdown"],
				properties: {
					operation: { type: "string", enum: ["create", "append"] },
				},
			},
		});
		expect(Object.keys(definition.input_schema.properties ?? {})).toEqual([
			"operation",
			"parent_url",
			"title",
			"page_url",
			"markdown",
		]);
	});

	it("create は親の下にページを作り、先頭に agent が作成・依頼者・元スレッドの行を入れる", async () => {
		const { tool, calls, context } = setup();

		const output = await tool.run(
			{
				operation: "create",
				parent_url: parentUrl,
				title: " 議事録 ",
				markdown: "# 決定事項",
			},
			context,
		);

		expect(output).toEqual({
			reply: `Notion にページを作りました: 議事録\n${newUrl}`,
			title: "議事録",
			url: newUrl,
		});
		expect(originLine(calls.find((call) => call.route === "POST pages"))).toBe(
			"agent が作成 · 依頼: slack U0ALICE · [元スレッド](https://slack.com/archives/C0DEV/p1700000000000100)",
		);
	});

	it("append はページの末尾に、agent が追記の行と内容を足してリンクを返す", async () => {
		const { tool, calls, context } = setup();

		const output = await tool.run(
			{ operation: "append", page_url: ` ${pageUrl} `, markdown: "- 追加" },
			context,
		);

		expect(output).toEqual({
			reply: `Notion のページに追記しました: 定例メモ\n${pageUrl}`,
			title: "定例メモ",
			url: pageUrl,
		});
		expect(calls.map((call) => call.route)).toEqual([
			`GET pages/${pageUuid}`,
			`PATCH blocks/${pageUuid}/children`,
		]);
		expect(originLine(calls[1])).toBe(
			"agent が追記 · 依頼: slack U0ALICE · [元スレッド](https://slack.com/archives/C0DEV/p1700000000000100)",
		);
		expect(calls[1].body?.children).toHaveLength(2);
	});

	it("append のリンクや内容が空、知らない operation は Notion を呼ばずに断る", async () => {
		const { tool, calls, context } = setup();

		await expect(
			tool.run({ operation: "append", page_url: " ", markdown: "x" }, context),
		).rejects.toThrow(
			new ToolError("追記する Notion のページのリンクが空です"),
		);
		await expect(
			tool.run(
				{ operation: "append", page_url: pageUrl, markdown: "\n" },
				context,
			),
		).rejects.toThrow(new ToolError("追記する内容が空です"));
		await expect(
			tool.run(
				{ operation: "delete", markdown: "x" } as unknown as Parameters<
					typeof tool.run
				>[0],
				context,
			),
		).rejects.toThrow(
			new ToolError(
				'operation は create・append のどれかで指定してください: "delete"',
			),
		);
		await expect(
			tool.run({ operation: "create", title: "a", markdown: "x" }, context),
		).rejects.toThrow("親にする Notion のページかデータベースのリンクが空です");
		expect(calls).toEqual([]);
	});

	it("英語のスレッドでは返信と出所の行を英語にする", async () => {
		const { tool, calls, context } = setup("en");

		const output = await tool.run(
			{ operation: "append", page_url: pageUrl, markdown: "More" },
			context,
		);

		expect(output.reply).toBe(`Added to the Notion page: 定例メモ\n${pageUrl}`);
		expect(originLine(calls[1])).toBe(
			"Added by agent · Requested by slack U0ALICE · [Original thread](https://slack.com/archives/C0DEV/p1700000000000100)",
		);
	});
});
