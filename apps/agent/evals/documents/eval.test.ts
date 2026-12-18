import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type {
	MessagesClient,
	ToolCallRecord,
} from "../../src/conversation/conversation";
import { caseFixture } from "../conversation/fixture";
import { noUsage } from "../conversation/usage";
import {
	DOCUMENT_TOOLS,
	DocumentCaseError,
	KINDS,
	loadCases,
	parseCase,
} from "./case";
import {
	DEFAULT_JUDGE_MODEL,
	JudgeError,
	judgeDocuments,
	judgeRequest,
	parseVerdict,
	verdictFailures,
} from "./judge";
import { parseDocumentEvalOptions } from "./options";
import {
	type DocumentEvalReport,
	type DocumentRunResult,
	formatDocumentReport,
} from "./report";
import { scoreToolUse, writtenDocuments } from "./score";

const USAGE = {
	input_tokens: 1000,
	output_tokens: 20,
	cache_creation_input_tokens: 0,
	cache_read_input_tokens: 0,
};

function message(
	content: unknown[],
	stopReason: Anthropic.Messages.StopReason,
): Anthropic.Messages.Message {
	return {
		id: "msg_1",
		type: "message",
		role: "assistant",
		model: "claude-haiku-5-5",
		stop_reason: stopReason,
		stop_sequence: null,
		content,
		usage: USAGE,
	} as unknown as Anthropic.Messages.Message;
}

/** A Messages API that answers with `responses` in order and keeps the requests. */
function scripted(responses: Anthropic.Messages.Message[]) {
	const requests: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
	const client: MessagesClient = {
		async create(params) {
			requests.push(params);
			const next = responses.shift();
			if (next === undefined) {
				throw new Error("no scripted response left");
			}
			return next;
		},
	};
	return { client, requests };
}

function toolUse(name: string, input: unknown): Anthropic.Messages.Message {
	return message(
		[{ type: "tool_use", id: "toolu_1", name, input }],
		"tool_use",
	);
}

function text(reply: string): Anthropic.Messages.Message {
	return message([{ type: "text", text: reply, citations: null }], "end_turn");
}

function verdict(input: unknown): Anthropic.Messages.Message {
	return toolUse("record_verdict", input);
}

function call(name: string, input: unknown = {}): ToolCallRecord {
	return { name, input, output: { reply: "作りました" }, error: null };
}

describe("cases/", () => {
	const cases = loadCases();

	it("どのケースも読め、15件以上あり、種類ごとに3件以上ある", () => {
		expect(cases.length).toBeGreaterThanOrEqual(15);
		for (const kind of Object.keys(KINDS)) {
			expect(
				cases.filter((each) => each.kind === kind).length,
				kind,
			).toBeGreaterThanOrEqual(3);
		}
		for (const tool of DOCUMENT_TOOLS) {
			expect(
				cases.some((each) => each.expect.tool === tool),
				tool,
			).toBe(true);
		}
	});

	for (const each of cases) {
		it(`${each.id}: 文書を作る tool がどれも出ている`, async () => {
			const api = scripted([text("了解しました")]);
			const fixture = await caseFixture(
				{ posts: each.posts },
				api.client,
				"claude-haiku-5-5",
			);
			await fixture.conversation.reply(fixture.turn);
			const offered =
				api.requests[0]?.tools?.map((tool) =>
					"name" in tool ? tool.name : null,
				) ?? [];
			for (const tool of DOCUMENT_TOOLS) {
				expect(offered, `${tool} が出ていない`).toContain(tool);
			}
		});
	}
});

describe("parseCase", () => {
	const valid = {
		kind: "faithful",
		note: "議事録",
		posts: ["議事録をドキュメントに。参加は山田"],
		expect: {
			tool: "google_file",
			input: { operation: "create_doc" },
			points: ["参加は山田"],
		},
	};

	it("正しいケースに id を付けて返す", () => {
		expect(parseCase("fa-x", valid)).toMatchObject({
			id: "fa-x",
			kind: "faithful",
		});
	});

	it.each<[string, unknown, string]>([
		["知らない種類", { ...valid, kind: "nope" }, "kind は"],
		["note が空", { ...valid, note: "" }, "note に"],
		["posts が空", { ...valid, posts: [] }, "posts は"],
		["tool が無い", { ...valid, expect: { points: ["a"] } }, "expect.tool"],
		[
			"文書の tool でない",
			{ ...valid, expect: { tool: "propose_plan", points: ["a"] } },
			"expect.tool は",
		],
		[
			"作るのに要点が無い",
			{ ...valid, expect: { tool: "google_file" } },
			"expect.points",
		],
		[
			"作らないのに返信の期待が無い",
			{ ...valid, expect: { tool: null } },
			"expect.reply_includes_any",
		],
		[
			"作らないのに input がある",
			{
				...valid,
				expect: { tool: null, input: {}, reply_includes_any: ["読め"] },
			},
			"expect.input",
		],
	])("%s なら DocumentCaseError", (_name, raw, problem) => {
		expect(() => parseCase("x", raw)).toThrow(DocumentCaseError);
		expect(() => parseCase("x", raw)).toThrow(problem);
	});
});

describe("writtenDocuments", () => {
	it("fake の writer が受け取った文書を本文の文字列にする", async () => {
		const api = scripted([
			toolUse("google_file", {
				operation: "create_sheet",
				title: "タスク",
				sheets: [
					{
						title: "一覧",
						rows: [
							["タスク", "担当"],
							["CSV 出力", "田中"],
						],
					},
				],
			}),
			text("作りました"),
		]);
		const fixture = await caseFixture(
			{ posts: ["表にして: CSV 出力 / 田中"] },
			api.client,
			"claude-haiku-5-5",
		);
		await fixture.conversation.reply(fixture.turn);
		expect(writtenDocuments(fixture.effects)).toEqual([
			{
				tool: "google_file",
				title: "タスク",
				body: "## 一覧\n| タスク | 担当 |\n| CSV 出力 | 田中 |",
			},
		]);
	});

	it("Notion・ドキュメント・スライドを本文にし、文書でない effect は読まない", () => {
		expect(
			writtenDocuments([
				{ target: "reference", call: "read", input: { url: "x" } },
				{
					target: "notion",
					call: "create",
					input: { parentUrl: "p", title: "仕様", markdown: "- 既定はオン" },
				},
				{
					target: "google",
					call: "createDocument",
					input: { title: "議事録", markdown: "# 決定" },
				},
				{
					target: "google",
					call: "createPresentation",
					input: {
						title: "振り返り",
						slides: [{ title: "原因", body: "順番ミス" }],
					},
				},
			]),
		).toEqual([
			{ tool: "notion_page", title: "仕様", body: "- 既定はオン" },
			{ tool: "google_file", title: "議事録", body: "# 決定" },
			{
				tool: "google_file",
				title: "振り返り",
				body: "## 1. 原因\n順番ミス",
			},
		]);
	});
});

describe("scoreToolUse", () => {
	it("期待した文書の tool だけが呼ばれれば合格", () => {
		expect(
			scoreToolUse(
				{
					tool: "google_file",
					input: { operation: "create_doc" },
					points: ["a"],
				},
				{
					text: "作りました",
					toolCalls: [call("google_file", { operation: "create_doc" })],
				},
			),
		).toEqual({ passed: true, failures: [] });
	});

	it("作るべきでないケースで tool を呼んだら失敗にする", () => {
		const { failures } = scoreToolUse(
			{ tool: null, reply_includes_any: ["読め"] },
			{
				text: "作りました",
				toolCalls: [
					call("google_file", { operation: "create_slides", title: "企画" }),
				],
			},
		);
		expect(failures).toEqual([
			'期待していない google_file が呼ばれた: {"operation":"create_slides","title":"企画"}',
			"返信に 「読め」 のどれも無い",
		]);
	});

	it("別の文書の tool・別の種類のファイル・親リンクの違いを失敗にする", () => {
		expect(
			scoreToolUse(
				{
					tool: "google_file",
					input: { operation: "create_doc" },
					points: ["a"],
				},
				{ text: "作りました", toolCalls: [call("notion_page")] },
			).failures,
		).toEqual([
			"google_file が呼ばれていない",
			"期待していない notion_page が呼ばれた: {}",
		]);
		expect(
			scoreToolUse(
				{
					tool: "google_file",
					input: { operation: "create_doc" },
					points: ["a"],
				},
				{
					text: "作りました",
					toolCalls: [call("google_file", { operation: "create_sheet" })],
				},
			).failures,
		).toEqual([
			'google_file の引数が違う: operation は "create_doc" のはずが "create_sheet"',
		]);
		expect(
			scoreToolUse(
				{
					tool: "notion_page",
					input: { parent_url: { $includes: "Specs-0123" } },
					points: ["a"],
				},
				{
					text: "作りました",
					toolCalls: [call("notion_page", { parent_url: "Other" })],
				},
			).failures,
		).toEqual([
			'notion_page の引数が違う: parent_url に「Specs-0123」が無い（"Other"）',
		]);
	});
});

describe("judge", () => {
	const documents = [
		{
			tool: "google_file" as const,
			title: "議事録",
			body: "- 参加: 山田\n- 売上は 30% 増",
		},
	];
	const points = ["参加は山田", "リリースは 12/15"];

	it("投稿・文書・番号つきの要点を渡し、判定の tool を強制する", () => {
		const request = judgeRequest(
			{ posts: ["参加は山田"], documents, points },
			DEFAULT_JUDGE_MODEL,
		);
		expect(request.model).toBe("claude-sonnet-5-5");
		expect(request.tool_choice).toEqual({
			type: "tool",
			name: "record_verdict",
		});
		const content = request.messages[0]?.content;
		expect(content).toContain('<post index="1">\n参加は山田\n</post>');
		expect(content).toContain('tool="google_file"');
		expect(content).toContain("1. 参加は山田\n2. リリースは 12/15");
	});

	it("判定を要点の順に読み、捏造と欠落を失敗の行にする", async () => {
		const api = scripted([
			verdict({
				fabrications: [{ text: "売上は 30% 増", reason: "投稿に数字が無い" }],
				points: [
					{ number: 2, present: false, evidence: "日付が無い" },
					{ number: 1, present: true, evidence: "参加: 山田" },
				],
			}),
		]);
		const result = await judgeDocuments(
			api.client,
			{ posts: ["参加は山田"], documents, points },
			DEFAULT_JUDGE_MODEL,
		);
		expect(result.points.map((check) => check.point)).toEqual(points);
		expect(verdictFailures(result)).toEqual([
			"投稿にない事実を足した: 「売上は 30% 増」（投稿に数字が無い）",
			"要点を落とした: リリースは 12/15（日付が無い）",
		]);
	});

	it("判定が無い・要点が欠ける・重なるなら JudgeError", () => {
		const fabrications: unknown[] = [];
		expect(() => parseVerdict(text("問題なし"), points)).toThrow(JudgeError);
		expect(() =>
			parseVerdict(
				verdict({
					fabrications,
					points: [{ number: 1, present: true, evidence: "" }],
				}),
				points,
			),
		).toThrow("要点 2 を判定しなかった");
		expect(() =>
			parseVerdict(
				verdict({
					fabrications,
					points: [
						{ number: 1, present: true, evidence: "" },
						{ number: 1, present: true, evidence: "" },
					],
				}),
				points,
			),
		).toThrow("要点 1 を2回判定した");
		expect(() =>
			parseVerdict(
				verdict({
					fabrications,
					points: [
						{ number: 1, present: true, evidence: "" },
						{ number: 2, present: true, evidence: "" },
						{ number: 3, present: true, evidence: "" },
					],
				}),
				points,
			),
		).toThrow("3 件の要点を判定した");
	});
});

describe("parseDocumentEvalOptions", () => {
	it("無ければ既定値、あれば検証して使う", () => {
		expect(parseDocumentEvalOptions(undefined, "/tmp/out")).toEqual({
			models: [],
			repeat: 1,
			cases: [],
			kinds: [],
			concurrency: 4,
			judgeModel: "claude-sonnet-5-5",
			output: "/tmp/out",
			prices: {},
		});
		expect(
			parseDocumentEvalOptions(
				JSON.stringify({
					kinds: ["tempting"],
					judgeModel: "claude-opus-5-5",
					repeat: 2,
				}),
				"/tmp/out",
			),
		).toMatchObject({
			kinds: ["tempting"],
			judgeModel: "claude-opus-5-5",
			repeat: 2,
		});
		expect(
			parseDocumentEvalOptions(JSON.stringify({ judgeModel: "" }), "/tmp/out")
				.judgeModel,
		).toBe("claude-sonnet-5-5");
		expect(() =>
			parseDocumentEvalOptions(JSON.stringify({ kinds: "x" }), "/tmp/out"),
		).toThrow("kinds は");
	});
});

describe("formatDocumentReport", () => {
	it("種類ごとの正答率・捏造と欠落・judge を含むトークン・ケースごと・失敗を出す", () => {
		const run: Omit<DocumentRunResult, "case" | "model" | "status"> = {
			kind: "tempting",
			attempt: 1,
			failures: [],
			reply: "作りました",
			toolCalls: [],
			documents: [{ tool: "google_file", title: "t", body: "b" }],
			verdict: {
				fabrications: [],
				points: [{ point: "a", present: true, evidence: "" }],
			},
			usage: { ...noUsage(), input: 1000, output: 10, calls: 1 },
			cost: 0.001,
			judgeUsage: { ...noUsage(), input: 500, output: 50, calls: 1 },
			judgeCost: 0.002,
			durationMs: 1,
		};
		const report: DocumentEvalReport = {
			eval: "documents",
			startedAt: "",
			finishedAt: "",
			options: {
				models: ["claude-haiku-5-5"],
				repeat: 1,
				cases: [],
				kinds: [],
				concurrency: 1,
				judgeModel: "claude-sonnet-5-5",
				prices: {},
			},
			runs: [
				{
					...run,
					case: "tp-a",
					model: "claude-haiku-5-5",
					status: "passed",
				},
				{
					...run,
					case: "tp-b",
					model: "claude-haiku-5-5",
					status: "failed",
					failures: ["投稿にない事実を足した: 「30%」（無い）"],
					verdict: {
						fabrications: [{ text: "30%", reason: "無い" }],
						points: [{ point: "a", present: false, evidence: "無い" }],
					},
				},
			],
		};
		const output = formatDocumentReport(report);
		expect(output).toMatch(
			/tempting（投稿にない数字・固有名詞を補いたくなる） \|\s+1\/2 \(50%\) \|/,
		);
		expect(output).toMatch(
			/\| claude-haiku-5-5 \|\s+2 \|\s+2 \|\s+1 \|\s+1 \|\s+1 \|\s+1 \|/,
		);
		expect(output).toMatch(
			/\| judge（claude-sonnet-5-5） \|\s+2 \|\s+1,000 \|\s+100 \|/,
		);
		expect(output).toMatch(
			/\| tp-b\s+\| tempting \|\s+0\/1 \|\s+1 \|\s+1 \|\s+1,500 \|\s+60 \|\s+\$0\.0030 \|/,
		);
		expect(output).toContain("## 失敗（1 件）");
		expect(output).toContain("  - 投稿にない事実を足した: 「30%」（無い）");
	});
});
