import { describe, expect, it, vi } from "vitest";
import {
	type AppendRowsOutcome,
	DocumentWriteError,
	type GoogleDocAppender,
	type GoogleFileWriter,
	type GoogleSheetAppender,
} from "../../documents/types";
import type { Locale } from "../../i18n/locale";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { type GoogleFileInput, googleFileTool } from "./google-file";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const DOC_URL = "https://docs.google.com/document/d/DOC1/edit";

const SHEET_URL = "https://docs.google.com/spreadsheets/d/S1/edit#gid=7";

/** The origin of what the tool writes in the test thread, whose context has no database to name alice from. */
const ORIGIN = {
	requesterName: null,
	threadUrl: "https://slack.com/archives/C0DEV/p10",
};

const SHARING =
	"（あなたのドライブにあり、example.com の人はリンクから閲覧できます）";

function setup() {
	const writer = {
		createDocument: vi.fn(async (input: { title: string }) => ({
			title: input.title,
			url: DOC_URL,
			sharedDomain: "example.com" as string | null,
		})),
		createSpreadsheet: vi.fn(async (input: { title: string }) => ({
			title: input.title,
			url: "https://docs.google.com/spreadsheets/d/SHEET1/edit",
			sharedDomain: "example.com" as string | null,
		})),
		createPresentation: vi.fn(async (input: { title: string }) => ({
			title: input.title,
			url: "https://docs.google.com/presentation/d/PRES1/edit",
			sharedDomain: "example.com" as string | null,
		})),
		appendDocument: vi.fn(async () => ({ title: "設計メモ", url: DOC_URL })),
		appendRows: vi.fn(
			async (): Promise<AppendRowsOutcome> => ({
				kind: "appended",
				title: "管理表",
				url: SHEET_URL,
				sheetTitle: "問い合わせ",
				rows: [
					[
						{ column: "件名", value: "文字\n化け" },
						{ column: "件数", value: "3" },
					],
				],
			}),
		),
	} satisfies GoogleFileWriter & GoogleDocAppender & GoogleSheetAppender;
	const context = (locale: Locale = "ja") =>
		({
			threadId: "slack:C0DEV:1.0",
			user: alice,
			locale,
			timeZone: "Asia/Tokyo",
		}) as unknown as ToolContext;
	const tool = googleFileTool({ writer });
	const run = (input: unknown, locale: Locale = "ja") =>
		tool.run(input as GoogleFileInput, context(locale));
	return { writer, run, tool };
}

describe("google_file の定義", () => {
	it("operation だけを必須にした tool として登録でき、操作ごとに読むプロパティを並べる", () => {
		const { tool } = setup();
		const [definition] = new ToolRegistry().register(tool).definitions();

		expect(definition).toMatchObject({
			name: "google_file",
			input_schema: {
				type: "object",
				required: ["operation"],
				properties: {
					operation: {
						type: "string",
						enum: [
							"create_doc",
							"append_doc",
							"create_sheet",
							"append_sheet",
							"create_slides",
						],
					},
				},
			},
		});
		expect(Object.keys(definition.input_schema.properties ?? {})).toEqual([
			"operation",
			"title",
			"markdown",
			"document_url",
			"sheets",
			"spreadsheet_url",
			"sheet_title",
			"rows",
			"slides",
		]);
	});
});

describe("google_file の create_doc", () => {
	it("依頼者のアカウントで Markdown からドキュメントを作り、出所を渡して共有の範囲を添えて返す", async () => {
		const { run, writer } = setup();

		const output = await run({
			operation: "create_doc",
			title: " 議事録 ",
			markdown: "# 決めたこと\n\n- 来週出す",
		});

		expect(writer.createDocument).toHaveBeenCalledWith(
			{ title: "議事録", markdown: "# 決めたこと\n\n- 来週出す" },
			alice,
			ORIGIN,
		);
		expect(output).toEqual({
			reply: `Google ドキュメントを作りました${SHARING}: 議事録\n${DOC_URL}`,
			title: "議事録",
			url: DOC_URL,
		});
	});

	it("個人のアカウントで共有しなかったら、誰にも共有していないと返す", async () => {
		const { run, writer } = setup();
		writer.createDocument.mockResolvedValueOnce({
			title: "議事録",
			url: DOC_URL,
			sharedDomain: null,
		});

		const output = await run({
			operation: "create_doc",
			title: "議事録",
			markdown: "x",
		});

		expect(output.reply).toBe(
			`Google ドキュメントを作りました（あなたのドライブにあり、まだ誰にも共有していません）: 議事録\n${DOC_URL}`,
		);
	});

	it("名前か中身が空なら writer を呼ばずに断る", async () => {
		const { run, writer } = setup();

		await expect(
			run({ operation: "create_doc", title: " ", markdown: "x" }),
		).rejects.toThrow(new ToolError("ファイルの名前が空です"));
		await expect(
			run({ operation: "create_doc", title: "a", markdown: "\n" }),
		).rejects.toThrow(new ToolError("ドキュメントの中身が空です"));
		await expect(run({ operation: "create_doc", title: "a" })).rejects.toThrow(
			new ToolError("ドキュメントの中身が空です"),
		);
		expect(writer.createDocument).not.toHaveBeenCalled();
	});
});

describe("google_file の append_doc", () => {
	it("リンクと内容と出所を渡して、追記したドキュメントのリンクを返す", async () => {
		const { run, writer } = setup();

		const output = await run({
			operation: "append_doc",
			document_url: ` ${DOC_URL} `,
			markdown: "- 追加",
		});

		expect(writer.appendDocument).toHaveBeenCalledWith(
			{ documentUrl: DOC_URL, markdown: "- 追加" },
			alice,
			ORIGIN,
		);
		expect(writer.createDocument).not.toHaveBeenCalled();
		expect(output).toEqual({
			reply: `Google ドキュメントに追記しました: 設計メモ\n${DOC_URL}`,
			title: "設計メモ",
			url: DOC_URL,
		});
	});

	it("リンクか内容が空なら writer を呼ばずに断る", async () => {
		const { run, writer } = setup();

		await expect(
			run({ operation: "append_doc", document_url: "", markdown: "x" }),
		).rejects.toThrow(
			new ToolError("追記する Google ドキュメントのリンクが空です"),
		);
		await expect(
			run({ operation: "append_doc", document_url: DOC_URL, markdown: " " }),
		).rejects.toThrow(new ToolError("追記する内容が空です"));
		expect(writer.appendDocument).not.toHaveBeenCalled();
	});

	it("writer が断った理由（連携のやり直しの案内など）をそのまま返す", async () => {
		const { run, writer } = setup();
		const reason =
			"Google ドキュメントに追記する権限がありません。もう一度「Google と連携して」と頼み、ドキュメントの編集も許可してください";
		writer.appendDocument.mockRejectedValueOnce(new DocumentWriteError(reason));

		await expect(
			run({ operation: "append_doc", document_url: DOC_URL, markdown: "x" }),
		).rejects.toThrow(new DocumentWriteError(reason));
	});
});

describe("google_file の create_sheet", () => {
	it("シートと行と出所を渡してスプレッドシートを作る", async () => {
		const { run, writer } = setup();
		const sheets = [
			{
				title: "2026",
				rows: [
					["月", "金額"],
					["1月", "100"],
				],
			},
			{ title: "メモ", rows: [] },
		];

		const output = await run({
			operation: "create_sheet",
			title: "売上",
			sheets,
		});

		expect(writer.createSpreadsheet).toHaveBeenCalledWith(
			{ title: "売上", sheets },
			alice,
			ORIGIN,
		);
		expect(output).toEqual({
			reply: `Google スプレッドシートを作りました${SHARING}: 売上\nhttps://docs.google.com/spreadsheets/d/SHEET1/edit`,
			title: "売上",
			url: "https://docs.google.com/spreadsheets/d/SHEET1/edit",
		});
	});

	it("文字列でないセルは文字列にする", async () => {
		const { run, writer } = setup();

		await run({
			operation: "create_sheet",
			title: "売上",
			sheets: [{ title: "a", rows: [[1, true, null]] }],
		});

		expect(writer.createSpreadsheet).toHaveBeenCalledWith(
			{ title: "売上", sheets: [{ title: "a", rows: [["1", "true", ""]] }] },
			alice,
			ORIGIN,
		);
	});

	it.each([
		[undefined, "スプレッドシートのシートが 1 つもありません"],
		[[], "スプレッドシートのシートが 1 つもありません"],
		[[{ title: " ", rows: [] }], "1 枚目のシートの名前が空です"],
		[
			[
				{ title: "Data", rows: [] },
				{ title: "data", rows: [] },
			],
			"シートの名前「data」が重なっています",
		],
		[[{ title: "a", rows: "x" }], "シート「a」の行が配列ではありません"],
	])("シートが %j なら断る", async (sheets, message) => {
		const { run, writer } = setup();

		const creating = run({ operation: "create_sheet", title: "売上", sheets });

		await expect(creating).rejects.toThrow(ToolError);
		await expect(creating).rejects.toThrow(message);
		expect(writer.createSpreadsheet).not.toHaveBeenCalled();
	});

	it("名前が空なら断る", async () => {
		const { run, writer } = setup();

		await expect(
			run({
				operation: "create_sheet",
				sheets: [{ title: "a", rows: [] }],
			}),
		).rejects.toThrow(new ToolError("ファイルの名前が空です"));
		expect(writer.createSpreadsheet).not.toHaveBeenCalled();
	});
});

describe("google_file の append_sheet", () => {
	it("列の名前ごとの値と出所を渡し、足した行とリンクを返す", async () => {
		const { run, writer } = setup();

		const output = await run({
			operation: "append_sheet",
			spreadsheet_url: ` ${SHEET_URL} `,
			rows: [{ 件名: " 文字化け ", 件数: 3, 担当: "" }],
		});

		expect(writer.appendRows).toHaveBeenCalledWith(
			{
				spreadsheetUrl: SHEET_URL,
				sheetTitle: null,
				rows: [{ 件名: "文字化け", 件数: "3" }],
			},
			alice,
			ORIGIN,
		);
		expect(output).toEqual({
			reply: `Google スプレッドシートに 1 行足しました: 管理表（シート「問い合わせ」）\n- 件名: 文字 化け / 件数: 3\n${SHEET_URL}`,
			title: "管理表",
			url: SHEET_URL,
		});
	});

	it("列が合わなければ、モデルが直せるエラーで実際の見出しを返す", async () => {
		const { run, writer } = setup();
		writer.appendRows.mockResolvedValueOnce({
			kind: "unresolved",
			reason: "実際の見出し: 件名",
		});

		await expect(
			run({
				operation: "append_sheet",
				spreadsheet_url: SHEET_URL,
				rows: [{ 題: "x" }],
			}),
		).rejects.toMatchObject({
			name: "ToolError",
			message: "実際の見出し: 件名",
			final: false,
		});
	});

	it.each([
		[
			{ rows: [{ a: "x" }] },
			"行を足す Google スプレッドシートのリンクが空です",
		],
		[{ spreadsheet_url: SHEET_URL, rows: [] }, "足す行がありません"],
		[
			{ spreadsheet_url: SHEET_URL, rows: [{ a: "x" }, { a: " " }] },
			"2 行目に入れる値がありません",
		],
	])("入力が %j なら writer を呼ばずに断る", async (input, message) => {
		const { run, writer } = setup();

		await expect(run({ operation: "append_sheet", ...input })).rejects.toThrow(
			new ToolError(message),
		);
		expect(writer.appendRows).not.toHaveBeenCalled();
	});
});

describe("google_file の create_slides", () => {
	it("タイトルと本文のスライドと出所を渡してスライドを作る", async () => {
		const { run, writer } = setup();

		const output = await run({
			operation: "create_slides",
			title: "ロードマップ",
			slides: [
				{ title: "Q1", body: "通知\n検索" },
				{ title: "Q2", body: "" },
			],
		});

		expect(writer.createPresentation).toHaveBeenCalledWith(
			{
				title: "ロードマップ",
				slides: [
					{ title: "Q1", body: "通知\n検索" },
					{ title: "Q2", body: "" },
				],
			},
			alice,
			ORIGIN,
		);
		expect(output).toEqual({
			reply: `Google スライドを作りました${SHARING}: ロードマップ\nhttps://docs.google.com/presentation/d/PRES1/edit`,
			title: "ロードマップ",
			url: "https://docs.google.com/presentation/d/PRES1/edit",
		});
	});

	it("スライドが無いか、タイトルも本文も無いスライドがあれば断る", async () => {
		const { run, writer } = setup();

		await expect(
			run({ operation: "create_slides", title: "a", slides: [] }),
		).rejects.toThrow("スライドが 1 枚もありません");
		await expect(
			run({
				operation: "create_slides",
				title: "a",
				slides: [
					{ title: "x", body: "y" },
					{ title: " ", body: "" },
				],
			}),
		).rejects.toThrow("2 枚目のスライドにタイトルも本文もありません");
		expect(writer.createPresentation).not.toHaveBeenCalled();
	});
});

describe("google_file の operation", () => {
	it("知らない operation は writer を呼ばずに断る", async () => {
		const { run, writer } = setup();

		await expect(
			run({ operation: "create", title: "a", markdown: "x" }),
		).rejects.toThrow(
			new ToolError(
				'operation は create_doc・append_doc・create_sheet・append_sheet・create_slides のどれかで指定してください: "create"',
			),
		);
		expect(writer.createDocument).not.toHaveBeenCalled();
		expect(writer.appendDocument).not.toHaveBeenCalled();
		expect(writer.createSpreadsheet).not.toHaveBeenCalled();
		expect(writer.createPresentation).not.toHaveBeenCalled();
	});
});

describe("google_file を英語のスレッドで使う", () => {
	it("返信と断る理由を英語にする", async () => {
		const { run, writer } = setup();
		writer.createDocument.mockResolvedValueOnce({
			title: "Minutes",
			url: DOC_URL,
			sharedDomain: null,
		});

		const document = await run(
			{ operation: "create_doc", title: "Minutes", markdown: "x" },
			"en",
		);
		const spreadsheet = await run(
			{
				operation: "create_sheet",
				title: "Sales",
				sheets: [{ title: "2026", rows: [] }],
			},
			"en",
		);
		const appended = await run(
			{ operation: "append_doc", document_url: DOC_URL, markdown: "x" },
			"en",
		);

		expect(document.reply).toBe(
			`Created a Google Docs file in your Drive (not shared with anyone yet): Minutes\n${DOC_URL}`,
		);
		expect(spreadsheet.reply).toBe(
			"Created a Google Sheets file in your Drive (people at example.com can view it from the link): Sales\nhttps://docs.google.com/spreadsheets/d/SHEET1/edit",
		);
		expect(appended.reply).toBe(
			`Added to the Google Docs file: 設計メモ\n${DOC_URL}`,
		);
		await expect(
			run(
				{
					operation: "create_slides",
					title: "a",
					slides: [{ title: " ", body: "" }],
				},
				"en",
			),
		).rejects.toThrow("Slide 1 has neither a title nor a body");
		await expect(
			run(
				{
					operation: "create_sheet",
					title: "Sales",
					sheets: [
						{ title: "Data", rows: [] },
						{ title: "data", rows: [] },
					],
				},
				"en",
			),
		).rejects.toThrow(
			'More than one sheet is named "data". Give each sheet its own name',
		);
	});
});

describe("google_file の失敗", () => {
	it("作るときの writer の DocumentWriteError はそのまま返す", async () => {
		const { run, writer } = setup();
		const failure = new DocumentWriteError(
			"Google にファイルを作るには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください",
		);
		writer.createDocument.mockRejectedValueOnce(failure);

		await expect(
			run({ operation: "create_doc", title: "a", markdown: "b" }),
		).rejects.toBe(failure);
	});
});
