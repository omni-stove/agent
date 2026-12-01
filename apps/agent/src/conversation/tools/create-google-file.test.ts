import { describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import {
	DocumentWriteError,
	type GoogleFileWriter,
} from "../../documents/types";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ToolContext } from "../../types";
import { NOT_REGISTERED_REASON } from "../../users/access";
import { D1UserRegistry, parseInitialUsers } from "../../users/registry";
import { ToolError } from "../errors";
import {
	createGoogleDocTool,
	createGoogleSheetTool,
	createGoogleSlidesTool,
} from "./create-google-file";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const mallory: ChatUser = { platform: "slack", userId: "U0MALLORY" };

function setup() {
	const { db } = fakeD1();
	const users = new D1UserRegistry({
		db,
		initialUsers: parseInitialUsers("slack:U0ALICE=alice-gh"),
	});
	const writer = {
		createDocument: vi.fn(async (input: { title: string }) => ({
			title: input.title,
			url: "https://docs.google.com/document/d/DOC1/edit",
		})),
		createSpreadsheet: vi.fn(async (input: { title: string }) => ({
			title: input.title,
			url: "https://docs.google.com/spreadsheets/d/SHEET1/edit",
		})),
		createPresentation: vi.fn(async (input: { title: string }) => ({
			title: input.title,
			url: "https://docs.google.com/presentation/d/PRES1/edit",
		})),
	} satisfies GoogleFileWriter;
	const deps = { writer, users };
	const context = (user = alice) =>
		({ threadId: "slack:C0DEV:1.0", user }) as unknown as ToolContext;
	return {
		writer,
		context,
		doc: createGoogleDocTool(deps),
		sheet: createGoogleSheetTool(deps),
		slides: createGoogleSlidesTool(deps),
	};
}

const SHARING = "（あなたのドライブにあり、まだ誰にも共有していません）";

describe("create_google_* の定義", () => {
	it("3 つの tool を登録でき、既存のファイルは編集できないことと投稿から書くことを説明に含める", () => {
		const { doc, sheet, slides } = setup();
		const definitions = new ToolRegistry()
			.register(doc)
			.register(sheet)
			.register(slides)
			.definitions();

		expect(definitions.map((definition) => definition.name)).toEqual([
			"create_google_doc",
			"create_google_sheet",
			"create_google_slides",
		]);
		const required = definitions.map(
			(definition) => definition.input_schema.required,
		);
		expect(required).toEqual([
			["title", "markdown"],
			["title", "sheets"],
			["title", "slides"],
		]);
		for (const definition of definitions) {
			expect(definition.description).toContain(
				"Existing files cannot be edited",
			);
			expect(definition.description).toContain(
				"Write its content only from what was written in the thread's posts",
			);
		}
	});
});

describe("create_google_doc", () => {
	it("依頼者のアカウントで Markdown からドキュメントを作り、共有していないことを添えて返す", async () => {
		const { doc, writer, context } = setup();

		const output = await doc.run(
			{ title: " 議事録 ", markdown: "# 決めたこと\n\n- 来週出す" },
			context(),
		);

		expect(writer.createDocument).toHaveBeenCalledWith(
			{ title: "議事録", markdown: "# 決めたこと\n\n- 来週出す" },
			alice,
		);
		expect(output).toEqual({
			reply: `Google ドキュメントを作りました${SHARING}: 議事録\nhttps://docs.google.com/document/d/DOC1/edit`,
			title: "議事録",
			url: "https://docs.google.com/document/d/DOC1/edit",
		});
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

describe("create_google_* の失敗", () => {
	it("未登録の利用者は断り、ファイルを作らない", async () => {
		const { doc, sheet, slides, writer, context } = setup();

		const ctx = context(mallory);
		const runs = [
			() => doc.run({ title: "a", markdown: "b" }, ctx),
			() => sheet.run({ title: "a", sheets: [{ title: "s", rows: [] }] }, ctx),
			() => slides.run({ title: "a", slides: [{ title: "s", body: "" }] }, ctx),
		];

		for (const run of runs) {
			const creating = run();
			await expect(creating).rejects.toThrow(ToolError);
			await expect(creating).rejects.toThrow(NOT_REGISTERED_REASON);
		}
		expect(writer.createDocument).not.toHaveBeenCalled();
		expect(writer.createSpreadsheet).not.toHaveBeenCalled();
		expect(writer.createPresentation).not.toHaveBeenCalled();
	});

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
