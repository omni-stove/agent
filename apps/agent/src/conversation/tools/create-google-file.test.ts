import { describe, expect, it, vi } from "vitest";
import {
	DocumentWriteError,
	type GoogleFileWriter,
} from "../../documents/types";
import type { Locale } from "../../i18n/locale";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { ToolError } from "../errors";
import {
	type CreateGoogleDocInput,
	createGoogleDoc,
	createGoogleSheetTool,
	createGoogleSlidesTool,
} from "./create-google-file";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };

function setup() {
	const writer = {
		createDocument: vi.fn(async (input: { title: string }) => ({
			title: input.title,
			url: "https://docs.google.com/document/d/DOC1/edit",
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
	} satisfies GoogleFileWriter;
	const deps = { writer };
	const context = (user = alice, locale: Locale = "ja") =>
		({ threadId: "slack:C0DEV:1.0", user, locale }) as unknown as ToolContext;
	return {
		writer,
		context,
		doc: {
			run: (input: CreateGoogleDocInput, toolContext: ToolContext) =>
				createGoogleDoc(writer, input, toolContext),
		},
		sheet: createGoogleSheetTool(deps),
		slides: createGoogleSlidesTool(deps),
	};
}

const SHARING =
	"（あなたのドライブにあり、example.com の人はリンクから閲覧できます）";

/** The origin of what the tools write in the test thread, whose context has no database to name alice from. */
const ORIGIN = {
	requesterName: null,
	threadUrl: "https://slack.com/archives/C0DEV/p10",
};

describe("create_google_* の定義", () => {
	it("2 つの tool を登録できる", () => {
		const { sheet, slides } = setup();
		const definitions = new ToolRegistry()
			.register(sheet)
			.register(slides)
			.definitions();

		expect(definitions.map((definition) => definition.name)).toEqual([
			"create_google_sheet",
			"create_google_slides",
		]);
		const required = definitions.map(
			(definition) => definition.input_schema.required,
		);
		expect(required).toEqual([
			["title", "sheets"],
			["title", "slides"],
		]);
	});
});

describe("createGoogleDoc", () => {
	it("依頼者のアカウントで Markdown からドキュメントを作り、共有していないことを添えて返す", async () => {
		const { doc, writer, context } = setup();

		const output = await doc.run(
			{ title: " 議事録 ", markdown: "# 決めたこと\n\n- 来週出す" },
			context(),
		);

		expect(writer.createDocument).toHaveBeenCalledWith(
			{ title: "議事録", markdown: "# 決めたこと\n\n- 来週出す" },
			alice,
			ORIGIN,
		);
		expect(output).toEqual({
			reply: `Google ドキュメントを作りました${SHARING}: 議事録\nhttps://docs.google.com/document/d/DOC1/edit`,
			title: "議事録",
			url: "https://docs.google.com/document/d/DOC1/edit",
		});
	});

	it("個人のアカウントで共有しなかったら、誰にも共有していないと返す", async () => {
		const { doc, writer, context } = setup();
		writer.createDocument.mockResolvedValueOnce({
			title: "議事録",
			url: "https://docs.google.com/document/d/DOC1/edit",
			sharedDomain: null,
		});

		const output = await doc.run({ title: "議事録", markdown: "x" }, context());

		expect(output.reply).toBe(
			"Google ドキュメントを作りました（あなたのドライブにあり、まだ誰にも共有していません）: 議事録\nhttps://docs.google.com/document/d/DOC1/edit",
		);
	});

	it("名前か中身が空なら断る", async () => {
		const { doc, writer, context } = setup();

		const unnamed = doc.run({ title: " ", markdown: "x" }, context());
		await expect(unnamed).rejects.toThrow("ファイルの名前が空です");
		const empty = doc.run({ title: "a", markdown: "\n" }, context());
		await expect(empty).rejects.toThrow("ドキュメントの中身が空です");
		expect(writer.createDocument).not.toHaveBeenCalled();
	});
});

describe("create_google_sheet", () => {
	it("シートと行を渡してスプレッドシートを作る", async () => {
		const { sheet, writer, context } = setup();

		const output = await sheet.run(
			{
				title: "売上",
				sheets: [
					{
						title: "2026",
						rows: [
							["月", "金額"],
							["1月", "100"],
						],
					},
					{ title: "メモ", rows: [] },
				],
			},
			context(),
		);

		expect(writer.createSpreadsheet).toHaveBeenCalledWith(
			{
				title: "売上",
				sheets: [
					{
						title: "2026",
						rows: [
							["月", "金額"],
							["1月", "100"],
						],
					},
					{ title: "メモ", rows: [] },
				],
			},
			alice,
			ORIGIN,
		);
		expect(output.reply).toBe(
			`Google スプレッドシートを作りました${SHARING}: 売上\nhttps://docs.google.com/spreadsheets/d/SHEET1/edit`,
		);
	});

	it("文字列でないセルは文字列にする", async () => {
		const { sheet, writer, context } = setup();

		await sheet.run(
			{
				title: "売上",
				sheets: [{ title: "a", rows: [[1, true, null]] }],
			} as never,
			context(),
		);

		expect(writer.createSpreadsheet).toHaveBeenCalledWith(
			{ title: "売上", sheets: [{ title: "a", rows: [["1", "true", ""]] }] },
			alice,
			ORIGIN,
		);
	});

	it.each([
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
		const { sheet, writer, context } = setup();

		const creating = sheet.run({ title: "売上", sheets } as never, context());

		await expect(creating).rejects.toThrow(ToolError);
		await expect(creating).rejects.toThrow(message);
		expect(writer.createSpreadsheet).not.toHaveBeenCalled();
	});
});

describe("create_google_slides", () => {
	it("タイトルと本文のスライドを渡してスライドを作る", async () => {
		const { slides, writer, context } = setup();

		const output = await slides.run(
			{
				title: "ロードマップ",
				slides: [
					{ title: "Q1", body: "通知\n検索" },
					{ title: "Q2", body: "" },
				],
			},
			context(),
		);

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
		expect(output.reply).toBe(
			`Google スライドを作りました${SHARING}: ロードマップ\nhttps://docs.google.com/presentation/d/PRES1/edit`,
		);
	});

	it("スライドが無いか、タイトルも本文も無いスライドがあれば断る", async () => {
		const { slides, writer, context } = setup();

		const none = slides.run({ title: "a", slides: [] }, context());
		await expect(none).rejects.toThrow("スライドが 1 枚もありません");
		const blank = slides.run(
			{
				title: "a",
				slides: [
					{ title: "x", body: "y" },
					{ title: " ", body: "" },
				],
			},
			context(),
		);
		await expect(blank).rejects.toThrow(
			"2 枚目のスライドにタイトルも本文もありません",
		);
		expect(writer.createPresentation).not.toHaveBeenCalled();
	});
});

describe("create_google_* を英語のスレッドで使う", () => {
	it("返信を英語にし、共有の有無と種類を英語で添える", async () => {
		const { doc, sheet, slides, writer, context } = setup();
		writer.createDocument.mockResolvedValueOnce({
			title: "Minutes",
			url: "https://docs.google.com/document/d/DOC1/edit",
			sharedDomain: null,
		});

		const document = await doc.run(
			{ title: "Minutes", markdown: "x" },
			context(alice, "en"),
		);
		const spreadsheet = await sheet.run(
			{ title: "Sales", sheets: [{ title: "2026", rows: [] }] },
			context(alice, "en"),
		);

		expect(document.reply).toBe(
			"Created a Google Docs file in your Drive (not shared with anyone yet): Minutes\nhttps://docs.google.com/document/d/DOC1/edit",
		);
		expect(spreadsheet.reply).toBe(
			"Created a Google Sheets file in your Drive (people at example.com can view it from the link): Sales\nhttps://docs.google.com/spreadsheets/d/SHEET1/edit",
		);
		await expect(
			slides.run(
				{ title: "a", slides: [{ title: " ", body: "" }] },
				context(alice, "en"),
			),
		).rejects.toThrow("Slide 1 has neither a title nor a body");
		await expect(
			sheet.run(
				{
					title: "Sales",
					sheets: [
						{ title: "Data", rows: [] },
						{ title: "data", rows: [] },
					],
				},
				context(alice, "en"),
			),
		).rejects.toThrow(
			'More than one sheet is named "data". Give each sheet its own name',
		);
	});
});

describe("create_google_* の失敗", () => {
	it("writer の DocumentWriteError はそのまま返す", async () => {
		const { doc, writer, context } = setup();
		const failure = new DocumentWriteError(
			"Google にファイルを作るには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください",
		);
		writer.createDocument.mockRejectedValueOnce(failure);

		const creating = doc.run({ title: "a", markdown: "b" }, context());

		await expect(creating).rejects.toBe(failure);
	});
});
