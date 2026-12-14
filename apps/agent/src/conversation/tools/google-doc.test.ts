import { describe, expect, it, vi } from "vitest";
import {
	DocumentWriteError,
	type GoogleDocAppender,
	type GoogleFileWriter,
} from "../../documents/types";
import type { Locale } from "../../i18n/locale";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { googleDocTool } from "./google-doc";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const DOC_URL = "https://docs.google.com/document/d/DOC1/edit";
const ORIGIN = {
	requesterName: null,
	threadUrl: "https://slack.com/archives/C0DEV/p10",
};

function setup() {
	const writer = {
		createDocument: vi.fn(async (input: { title: string }) => ({
			title: input.title,
			url: DOC_URL,
			sharedDomain: "example.com" as string | null,
		})),
		createSpreadsheet: vi.fn(),
		createPresentation: vi.fn(),
		appendDocument: vi.fn(async () => ({ title: "設計メモ", url: DOC_URL })),
	} satisfies GoogleFileWriter & GoogleDocAppender;
	const context = (locale: Locale = "ja") =>
		({
			threadId: "slack:C0DEV:1.0",
			user: alice,
			locale,
		}) as unknown as ToolContext;
	return { writer, context, tool: googleDocTool({ writer }) };
}

describe("google_doc", () => {
	it("operation と markdown を必須にした tool として登録できる", () => {
		const { tool } = setup();
		const [definition] = new ToolRegistry().register(tool).definitions();

		expect(definition).toMatchObject({
			name: "google_doc",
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
			"title",
			"document_url",
			"markdown",
		]);
	});

	it("create は create_google_doc と同じく依頼者のドライブに作り、出所を渡す", async () => {
		const { tool, writer, context } = setup();

		const output = await tool.run(
			{ operation: "create", title: " 議事録 ", markdown: "# 決定" },
			context(),
		);

		expect(writer.createDocument).toHaveBeenCalledWith(
			{ title: "議事録", markdown: "# 決定" },
			alice,
			ORIGIN,
		);
		expect(output).toEqual({
			reply: `Google ドキュメントを作りました（あなたのドライブにあり、example.com の人はリンクから閲覧できます）: 議事録\n${DOC_URL}`,
			title: "議事録",
			url: DOC_URL,
		});
	});

	it("append はリンクと内容と出所を渡して、追記したドキュメントのリンクを返す", async () => {
		const { tool, writer, context } = setup();

		const output = await tool.run(
			{ operation: "append", document_url: ` ${DOC_URL} `, markdown: "- 追加" },
			context(),
		);

		expect(writer.appendDocument).toHaveBeenCalledWith(
			{ documentUrl: DOC_URL, markdown: "- 追加" },
			alice,
			ORIGIN,
		);
		expect(output).toEqual({
			reply: `Google ドキュメントに追記しました: 設計メモ\n${DOC_URL}`,
			title: "設計メモ",
			url: DOC_URL,
		});
	});

	it("append のリンクや内容が空、知らない operation は writer を呼ばずに断る", async () => {
		const { tool, writer, context } = setup();

		await expect(
			tool.run(
				{ operation: "append", document_url: "", markdown: "x" },
				context(),
			),
		).rejects.toThrow(
			new ToolError("追記する Google ドキュメントのリンクが空です"),
		);
		await expect(
			tool.run(
				{ operation: "append", document_url: DOC_URL, markdown: " " },
				context(),
			),
		).rejects.toThrow(new ToolError("追記する内容が空です"));
		await expect(
			tool.run(
				{ operation: "replace", markdown: "x" } as unknown as Parameters<
					typeof tool.run
				>[0],
				context(),
			),
		).rejects.toThrow(
			'operation は create・append のどれかで指定してください: "replace"',
		);
		expect(writer.appendDocument).not.toHaveBeenCalled();
		expect(writer.createDocument).not.toHaveBeenCalled();
	});

	it("writer が断った理由（連携のやり直しの案内など）をそのまま返す", async () => {
		const { tool, writer, context } = setup();
		const reason =
			"Google ドキュメントに追記する権限がありません。もう一度「Google と連携して」と頼み、ドキュメントの編集も許可してください";
		writer.appendDocument.mockRejectedValueOnce(new DocumentWriteError(reason));

		await expect(
			tool.run(
				{ operation: "append", document_url: DOC_URL, markdown: "x" },
				context(),
			),
		).rejects.toThrow(new DocumentWriteError(reason));
	});

	it("英語のスレッドでは返信を英語にする", async () => {
		const { tool, context } = setup();

		const output = await tool.run(
			{ operation: "append", document_url: DOC_URL, markdown: "x" },
			context("en"),
		);

		expect(output.reply).toBe(
			`Added to the Google Docs file: 設計メモ\n${DOC_URL}`,
		);
	});
});
