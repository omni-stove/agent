import { describe, expect, it } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import { DocumentWriteError } from "../../documents/types";
import { NotionApiPageWriter } from "../../notion/writer";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { NOT_REGISTERED_REASON } from "../../users/access";
import { D1UserRegistry, parseInitialUsers } from "../../users/registry";
import { ToolError } from "../errors";
import { createNotionPageTool } from "./create-notion-page";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const mallory: ChatUser = { platform: "slack", userId: "U0MALLORY" };
const parentUuid = "01234567-89ab-cdef-0123-456789abcdef";
const parentUrl =
	"https://www.notion.so/acme/Spec-0123456789abcdef0123456789abcdef";
const newUuid = "fedcba98-7654-3210-fedc-ba9876543210";
const newUrl = "https://www.notion.so/acme/fedcba9876543210fedcba9876543210";

/** The tool with a real writer on a fake Notion API where `parentUrl` is a shared page. */
function setup(answers: Record<string, () => unknown> = {}) {
	const routes: string[] = [];
	const handlers: Record<string, () => unknown> = {
		[`GET pages/${parentUuid}`]: () => ({ object: "page", id: parentUuid }),
		"POST pages": () => ({ object: "page", id: newUuid, url: newUrl }),
		...answers,
	};
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const route = `${init?.method ?? "GET"} ${new URL(String(input)).pathname.replace("/v1/", "")}`;
		routes.push(route);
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
	const { db } = fakeD1();
	const users = new D1UserRegistry({
		db,
		initialUsers: parseInitialUsers("slack:U0ALICE=alice-gh"),
	});
	const tool = createNotionPageTool({
		writer: new NotionApiPageWriter({ token: "ntn_test", fetch: fetcher }),
		users,
	});
	const context = (user = alice) =>
		({ threadId: "slack:C0DEV:1.0", user }) as unknown as ToolContext;
	return { tool, routes, context };
}

describe("create_notion_page", () => {
	it("parent_url・title・markdown を取る tool として登録できる", () => {
		const { tool } = setup();
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "create_notion_page",
			input_schema: {
				type: "object",
				required: ["parent_url", "title", "markdown"],
			},
		});
		expect(definition.description).toContain("do not call it");
		expect(definition.description).toContain("cannot edit");
	});

	it("ページを作り、タイトルとリンクを返信にする", async () => {
		const { tool, routes, context } = setup();

		const output = await tool.run(
			{
				parent_url: ` ${parentUrl} `,
				title: " 議事録 ",
				markdown: "# 決定事項",
			},
			context(),
		);

		expect(output).toEqual({
			reply: `Notion にページを作りました: 議事録\n${newUrl}`,
			title: "議事録",
			url: newUrl,
		});
		expect(routes).toEqual([`GET pages/${parentUuid}`, "POST pages"]);
	});

	it("未登録のユーザーは Notion を呼ばずに断る", async () => {
		const { tool, routes, context } = setup();

		const running = tool.run(
			{ parent_url: parentUrl, title: "議事録", markdown: "本文" },
			context(mallory),
		);

		await expect(running).rejects.toThrow(ToolError);
		await expect(running).rejects.toThrow(NOT_REGISTERED_REASON);
		expect(routes).toEqual([]);
	});

	it("空のリンクとタイトルは断る", async () => {
		const { tool, routes, context } = setup();

		await expect(
			tool.run({ parent_url: " ", title: "議事録", markdown: "" }, context()),
		).rejects.toThrow("親にする Notion のページかデータベースのリンクが空です");
		await expect(
			tool.run({ parent_url: parentUrl, title: " ", markdown: "" }, context()),
		).rejects.toThrow("ページのタイトルが空です");
		expect(routes).toEqual([]);
	});

	it("writer が断った理由をそのまま返す", async () => {
		const { tool, context } = setup({
			"POST pages": () => ({
				object: "error",
				status: 403,
				code: "restricted_resource",
			}),
		});

		const running = tool.run(
			{ parent_url: parentUrl, title: "議事録", markdown: "本文" },
			context(),
		);

		await expect(running).rejects.toThrow(DocumentWriteError);
		await expect(running).rejects.toThrow(
			"Notion の integration にコンテンツを挿入する権限がありません",
		);
	});
});
