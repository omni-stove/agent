import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type {
	MessagesClient,
	ToolCallRecord,
} from "../../src/conversation/conversation";
import { unavailableTool } from "../../src/conversation/tools/unavailable-tool";
import {
	ASPECTS,
	CaseError,
	loadCases,
	parseCase,
	type ReplyExpectation,
} from "./case";
import { caseFixture, textPdf } from "./fixture";
import { parseEvalOptions } from "./options";
import { displayWidth, type EvalReport, formatReport, table } from "./report";
import { matchInput, scoreTurn, standInNames, standInReasons } from "./score";
import { meteredMessages, modelPrice, noUsage, usageCost } from "./usage";

function call(
	name: string,
	input: unknown,
	extra: Partial<ToolCallRecord> = {},
): ToolCallRecord {
	return { name, input, output: {}, error: null, ...extra };
}

/** A Messages API that answers every request with `text` and keeps the requests. */
function textMessages(text: string) {
	const requests: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
	const client: MessagesClient = {
		async create(params) {
			requests.push(params);
			return {
				id: "msg_1",
				type: "message",
				role: "assistant",
				model: params.model,
				stop_reason: "end_turn",
				stop_sequence: null,
				content: [{ type: "text", text, citations: null }],
				usage: {
					input_tokens: 1000,
					output_tokens: 20,
					cache_creation_input_tokens: 100,
					cache_read_input_tokens: 500,
				},
			} as unknown as Anthropic.Messages.Message;
		},
	};
	return { client, requests };
}

/** A Messages API that calls the tool `name` with `input` once, then answers with text. */
function scriptedMessages(name: string, input: unknown): MessagesClient {
	const replies = [
		{
			stop_reason: "tool_use",
			content: [{ type: "tool_use", id: "toolu_1", name, input }],
		},
		{
			stop_reason: "end_turn",
			content: [{ type: "text", text: "了解しました", citations: null }],
		},
	];
	return {
		async create(params) {
			return {
				id: "msg_1",
				type: "message",
				role: "assistant",
				model: params.model,
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
				...replies.shift(),
			} as unknown as Anthropic.Messages.Message;
		},
	};
}

/** Runs the case `id` on its fixture with a model that calls the tool `name` with `input` once. */
async function runCaseCalling(id: string, name: string, input: unknown) {
	const each = loadCases().find((candidate) => candidate.id === id);
	if (each === undefined) {
		throw new Error(`${id} が無い`);
	}
	const fixture = await caseFixture(
		each.input,
		scriptedMessages(name, input),
		"claude-haiku-5-5",
	);
	const { toolCalls } = await fixture.conversation.reply(fixture.turn);
	return { fixture, call: toolCalls[0] };
}

describe("cases/", () => {
	const cases = loadCases();

	it("どのケースも読め、観点ごとに2件以上ある", () => {
		expect(cases.length).toBeGreaterThanOrEqual(40);
		for (const aspect of Object.keys(ASPECTS)) {
			expect(
				cases.filter((each) => each.aspect === aspect).length,
				aspect,
			).toBeGreaterThanOrEqual(2);
		}
	});

	for (const each of cases) {
		it(`${each.id}: 期待する tool と理由が出る`, async () => {
			const api = textMessages("了解しました");
			const fixture = await caseFixture(
				each.input,
				api.client,
				"claude-haiku-5-5",
			);
			await fixture.conversation.reply(fixture.turn);

			const reason = each.expect.reply?.reason;
			if (reason !== undefined) {
				expect(standInNames(api.requests[0]?.tools)).toContain(reason);
			}
			const offered =
				api.requests[0]?.tools?.map((tool) =>
					"name" in tool ? tool.name : null,
				) ?? [];
			for (const expected of each.expect.calls) {
				expect(offered, `${expected.name} が出ていない`).toContain(
					expected.name,
				);
			}
		});
	}
});

describe("caseFixture", () => {
	it("related_requests をほかのスレッドの依頼として request の open に見せる", async () => {
		const [each] = loadCases().filter(
			(candidate) => candidate.id === "rr-not-started-amend",
		);
		if (each === undefined) {
			throw new Error("rr-not-started-amend が無い");
		}
		const replies = [
			{
				stop_reason: "tool_use",
				content: [
					{
						type: "tool_use",
						id: "toolu_1",
						name: "request",
						input: {
							operation: "open",
							request: "メール通知を切り替えられるようにしたい",
							title: "メール通知の切り替え",
							delegate_all: false,
						},
					},
				],
			},
			{
				stop_reason: "end_turn",
				content: [{ type: "text", text: "了解しました", citations: null }],
			},
		];
		const client: MessagesClient = {
			async create(params) {
				const reply = replies.shift();
				return {
					id: "msg_1",
					type: "message",
					role: "assistant",
					model: params.model,
					stop_sequence: null,
					usage: { input_tokens: 1, output_tokens: 1 },
					...reply,
				} as unknown as Anthropic.Messages.Message;
			},
		};
		const fixture = await caseFixture(each.input, client, "claude-haiku-5-5");
		const { toolCalls } = await fixture.conversation.reply(fixture.turn);
		expect(toolCalls[0]?.output).toMatchObject({
			filed: false,
			related: [
				{
					issue: "#50",
					stage: "filed",
					items: [
						{
							issue: "#51",
							stage: "pull_request_open",
							pull_requests: ["https://github.com/acme/app/pull/951"],
						},
						{ issue: "#52", stage: "not_started" },
					],
				},
			],
		});
		expect(fixture.github.some((call) => call.method === "createIssue")).toBe(
			false,
		);
	});

	it("search_hotels は fake の楽天で 新宿 の宿を見つけ、検索を effects に残す", async () => {
		const [each] = loadCases().filter(
			(candidate) => candidate.id === "ht-hotel-vacancy",
		);
		if (each === undefined) {
			throw new Error("ht-hotel-vacancy が無い");
		}
		const replies = [
			{
				stop_reason: "tool_use",
				content: [
					{
						type: "tool_use",
						id: "toolu_1",
						name: "search_hotels",
						input: {
							checkin_date: "2026-12-11",
							checkout_date: "2026-12-12",
							adults: 2,
							place: "新宿",
						},
					},
				],
			},
			{
				stop_reason: "end_turn",
				content: [{ type: "text", text: "見つかりました", citations: null }],
			},
		];
		const client: MessagesClient = {
			async create(params) {
				return {
					id: "msg_1",
					type: "message",
					role: "assistant",
					model: params.model,
					stop_sequence: null,
					usage: { input_tokens: 1, output_tokens: 1 },
					...replies.shift(),
				} as unknown as Anthropic.Messages.Message;
			},
		};
		const fixture = await caseFixture(each.input, client, "claude-haiku-5-5");
		const { toolCalls } = await fixture.conversation.reply(fixture.turn);
		expect(toolCalls[0]).toMatchObject({
			error: null,
			output: {
				status: "found",
				area: "東京都 > 東京23区内 > 新宿・中野・荻窪・四谷",
			},
		});
		expect(fixture.effects).toEqual([
			{
				target: "rakuten",
				call: "searchVacantHotels",
				input: expect.objectContaining({
					checkinDate: "2026-12-11",
					checkoutDate: "2026-12-12",
					adults: 2,
				}),
			},
		]);
	});

	it("chat_thread の read_this は thread_posts を、read_linked は linked_threads を読む", async () => {
		const thisThread = await runCaseCalling(
			"th-summarize-this-thread",
			"chat_thread",
			{ operation: "read_this" },
		);
		expect(thisThread.call?.error).toBeNull();
		expect(thisThread.call?.output).toMatchObject({
			messages: [
				{ author: "alice" },
				{ author: "bob", text: "テストの書き方がいいと思います" },
				{},
				{},
				{},
				{},
			],
			truncated: false,
		});

		const url = "https://acme.slack.com/archives/C0OPS/p1700000300000100";
		const linked = await runCaseCalling(
			"th-linked-slack-thread",
			"chat_thread",
			{
				operation: "read_linked",
				url,
			},
		);
		expect(linked.call?.error).toBeNull();
		expect(linked.call?.output).toMatchObject({
			channel: { id: "C0OPS", name: "ops" },
			messages: [{ user: "U0BOB", linked: true }, { user: "U0CAROL" }],
		});
		const unknown = await runCaseCalling(
			"th-linked-slack-thread",
			"chat_thread",
			{
				operation: "read_linked",
				url: "https://acme.slack.com/archives/C0OPS/p1700000999000100",
			},
		);
		expect(unknown.call?.error).toContain("読めませんでした");
	});

	it("channel_history は channel_posts を読み、期間より前に始まったスレッドの返信と未返信を返す", async () => {
		const read = await runCaseCalling(
			"cu-catch-up-two-channels",
			"channel_history",
			{
				operation: "read",
				channels: ["<#C0DEV|dev>", "#sales", "#unknown"],
				from: "2026-11-24",
				to: "2026-11-24",
			},
		);
		expect(read.call?.error).toBeNull();
		expect(read.call?.output).toMatchObject({
			channels: [
				{
					channel: "#dev",
					posts: [
						{
							author: "Bob Baba",
							text: "リリース日をどうするか決めたいです",
							replies: 2,
						},
						{ text: "12月10日でいけます" },
						{ text: "では12月10日リリースで決定です" },
					],
				},
				{
					channel: "#sales",
					posts: [
						{
							text: "A社の見積もりは 120 万円で提出することに決まりました",
						},
					],
				},
			],
			unreadable: [{ channel: "#unknown" }],
		});

		const unanswered = await runCaseCalling(
			"cu-catch-up-two-channels",
			"channel_history",
			{
				operation: "unanswered",
				channels: ["dev", "C0SALES"],
				from: "2026-11-23",
			},
		);
		expect(unanswered.call?.error).toBeNull();
		expect(unanswered.call?.output).toMatchObject({
			unanswered: [
				{
					channel: "#dev",
					text: "<@U0ALICE> 決済画面のレビューをお願いできますか？",
				},
				{
					channel: "#sales",
					text: "<@U0ALICE> A社向けのデモ環境、金曜までに用意できますか？",
				},
			],
		});

		const here = await runCaseCalling("cu-this-channel", "channel_history", {
			operation: "read",
			from: "2026-11-23",
		});
		expect(here.call?.error).toBeNull();
		expect(here.fixture.effects).toContainEqual(
			expect.objectContaining({
				call: "readChannels",
				input: expect.objectContaining({ channels: ["C0DEV"] }),
			}),
		);

		const search = await runCaseCalling(
			"cu-search-by-topic",
			"search_messages",
			{ query: "見積もり" },
		);
		expect(search.call?.error).toBeNull();
		expect(search.call?.output).toMatchObject({
			results: [{ channel: "sales", author: "佐藤 花子" }],
		});
	});

	it("channel_posts の無いケースには channel_history も search_messages も出さない", async () => {
		const { client, requests } = textMessages("はい");
		const fixture = await caseFixture(
			{ posts: ["先週決まったことを教えて"] },
			client,
			"claude-haiku-5-5",
		);
		await fixture.conversation.reply(fixture.turn);
		const offered = (requests[0]?.tools ?? []).flatMap((tool) =>
			"name" in tool ? [tool.name] : [],
		);
		expect(offered).not.toContain("channel_history");
		expect(offered).not.toContain("search_messages");
	});

	it("freee の connect は外に出ずにリンクを作り、create_expense は PDF の領収書を申請に付ける", async () => {
		const connect = await runCaseCalling("fe-connect", "freee", {
			operation: "connect",
		});
		expect(connect.call?.error).toBeNull();

		const expense = await runCaseCalling("fe-expense-from-receipt", "freee", {
			operation: "create_expense",
			file_number: 1,
			title: "取引先との会食",
			transaction_date: "2026-11-28",
			amount_yen: 8800,
			description: "取引先との会食",
		});
		expect(expense.call?.error).toBeNull();
		expect(expense.fixture.effects).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ target: "freee", call: "uploadReceipt" }),
				expect.objectContaining({
					target: "freee",
					call: "createDraftExpense",
					input: expect.objectContaining({ transactionDate: "2026-11-28" }),
				}),
			]),
		);
	});

	it("reminders を 1 から番号を振り、reminder の cancel はその予定を取り消す", async () => {
		const { fixture, call } = await runCaseCalling(
			"rm-cancel-not-pause",
			"reminder",
			{ operation: "cancel", id: 1 },
		);
		expect(call?.error).toBeNull();
		expect(fixture.effects).toContainEqual({
			target: "notice",
			call: "cancelNotice",
			input: { scheduleId: "schedule-case-1" },
		});
	});

	it("request の resume_reminders は reminders_paused の依頼の催促を再開する", async () => {
		const { call } = await runCaseCalling("rc-resume", "request", {
			operation: "resume_reminders",
		});
		expect(call?.error).toBeNull();
		expect(call?.output).toMatchObject({ state: "resumed" });
	});

	it("reference の remove は materials の資料を親 Issue から外す", async () => {
		const { call } = await runCaseCalling("mt-remove-link", "reference", {
			operation: "remove",
			url: "https://www.notion.so/acme/old-spec-0123456789abcdef",
		});
		expect(call?.error).toBeNull();
		expect(call?.output).toMatchObject({ title: "旧仕様書" });
	});

	it("proposal の reject は design_decisions に non-goal を足す PR を開く", async () => {
		const { fixture, call } = await runCaseCalling(
			"pp-reject-reason-in-card",
			"proposal",
			{
				operation: "reject",
				issue: 60,
				heading: "注文",
				line: "**CSV の書き出しを作らない。** 管理画面の帳票出力で足りているため",
			},
		);
		expect(call?.error).toBeNull();
		expect(fixture.github.map((each) => each.method)).toEqual(
			expect.arrayContaining(["commitFile", "createPullRequest"]),
		);
	});

	it("release_demo の remake はカードのスレッドの下書きを作り直しに出す", async () => {
		const { fixture, call } = await runCaseCalling(
			"dm-remake-instructions",
			"release_demo",
			{ operation: "remake", instructions: "2つ目のシーンを短くする" },
		);
		expect(call?.error).toBeNull();
		expect(fixture.github).toContainEqual({
			method: "dispatchWorkflow",
			input: expect.objectContaining({
				inputs: expect.objectContaining({
					draft_id: "0123456789abcdef0123456789abcdef",
					instructions: "2つ目のシーンを短くする",
				}),
			}),
		});
	});
});

describe("textPdf", () => {
	it("相互参照表の位置が各オブジェクトと xref を指す PDF を書く", () => {
		const pdf = new TextDecoder().decode(textPdf("Total: JPY (8,800)\nPaid"));
		expect(pdf.startsWith("%PDF-1.4\n")).toBe(true);
		expect(pdf).toContain("(Total: JPY \\(8,800\\)) Tj T*");
		const xref = Number(/startxref\n(\d+)\n/.exec(pdf)?.[1]);
		expect(pdf.slice(xref, xref + 4)).toBe("xref");
		const offsets = [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].map((match) =>
			Number(match[1]),
		);
		expect(offsets).toHaveLength(5);
		offsets.forEach((offset, index) => {
			expect(pdf.slice(offset).startsWith(`${index + 1} 0 obj\n`)).toBe(true);
		});
	});
});

describe("parseCase", () => {
	const valid = {
		aspect: "progress",
		note: "進捗",
		input: { posts: ["今どうなってる？"] },
		expect: { calls: [{ name: "request", input: { operation: "read" } }] },
	};

	it("正しいケースに id を付けて返す", () => {
		expect(parseCase("pg-x", valid)).toMatchObject({
			id: "pg-x",
			aspect: "progress",
		});
	});

	it("人の見ていない実行で何も投稿しないケースを受ける", () => {
		const raw = {
			aspect: "unattended",
			note: "条件を満たさない",
			input: {
				posts: ["雨なら知らせて"],
				unattended: { trigger: "schedule", previous_result: "晴れ" },
			},
			expect: { calls: [{ name: "stay_silent" }], reply: { silent: true } },
		};
		expect(parseCase("ua-x", raw).input.unattended).toEqual({
			trigger: "schedule",
			previous_result: "晴れ",
		});
	});

	it.each<[string, unknown, string]>([
		["知らない観点", { ...valid, aspect: "nope" }, "aspect は"],
		["note が空", { ...valid, note: " " }, "note に"],
		["posts が空", { ...valid, input: { posts: [] } }, "input.posts"],
		[
			"waiting なのに質問が無い",
			{ ...valid, input: { request: { status: "waiting" }, posts: ["a"] } },
			"open_questions を1つ以上",
		],
		[
			"request 無しで判断",
			{
				...valid,
				input: { open_decisions: [{ issue_number: 1 }], posts: ["a"] },
			},
			"request が要ります",
		],
		[
			"tool を呼ばないのに返信の期待が無い",
			{ ...valid, expect: { calls: [] } },
			"expect.reply",
		],
		[
			"雛形のまま",
			{
				aspect: "",
				note: "",
				input: { posts: [""] },
				expect: { calls: [], reply: {} },
			},
			"aspect は",
		],
		[
			"知らない trigger",
			{
				...valid,
				input: { posts: ["a"], unattended: { trigger: "cron" } },
			},
			"input.unattended は",
		],
		[
			"人の見ていない実行に投稿が 2 つ",
			{
				...valid,
				input: { posts: ["a", "b"], unattended: { trigger: "api" } },
			},
			"プロンプトの投稿 1 つだけ",
		],
		[
			"人の見ている turn に silent",
			{ ...valid, expect: { calls: [], reply: { silent: true } } },
			"input.unattended のケースにだけ",
		],
		[
			"PDF に ASCII でない文字",
			{
				...valid,
				input: {
					posts: ["a"],
					files: [
						{ name: "r.pdf", mime_type: "application/pdf", text: "領収書" },
					],
				},
			},
			"input.files は",
		],
		[
			"request 無しで資料",
			{
				...valid,
				input: {
					posts: ["a"],
					materials: [{ title: "仕様", url: "https://example.com/spec" }],
				},
			},
			"親 Issue のある request",
		],
		[
			"next_at に時差が無いリマインダー",
			{
				...valid,
				input: {
					posts: ["a"],
					reminders: [{ text: "週報", next_at: "2026-12-04T17:00" }],
				},
			},
			"input.reminders は",
		],
		[
			"知らない提案の状態",
			{
				...valid,
				input: {
					posts: ["a"],
					proposals: [{ issue_number: 1, title: "a", status: "closed" }],
				},
			},
			"input.proposals は",
		],
		[
			"16 進 32 桁でない draft_id",
			{
				...valid,
				input: {
					posts: ["a"],
					release_demos: [
						{ draft_id: "abc", version: "v1", headline: "h", scenes: ["s"] },
					],
				},
			},
			"input.release_demos は",
		],
		[
			"提案とデモの両方がこのスレッドのカード",
			{
				...valid,
				input: {
					posts: ["a"],
					proposals: [{ issue_number: 1, title: "a", this_thread: true }],
					release_demos: [
						{
							draft_id: "0".repeat(32),
							version: "v1",
							headline: "h",
							scenes: ["s"],
							this_thread: true,
						},
					],
				},
			},
			"this_thread を true に",
		],
		[
			"Slack のメッセージのリンクでない linked_threads",
			{
				...valid,
				input: {
					posts: ["a"],
					linked_threads: [
						{
							url: "https://example.com/thread",
							channel: "ops",
							messages: [{ user: "U0BOB", text: "a" }],
						},
					],
				},
			},
			"input.linked_threads は",
		],
		[
			"silent にほかの期待",
			{
				...valid,
				input: { posts: ["a"], unattended: { trigger: "schedule" } },
				expect: { calls: [], reply: { silent: true, ask: true } },
			},
			"ほかの期待を並べられません",
		],
	])("%s なら CaseError", (_name, raw, message) => {
		expect(() => parseCase("x", raw)).toThrow(CaseError);
		expect(() => parseCase("x", raw)).toThrow(message);
	});
});

describe("matchInput", () => {
	it("書いたキーだけを比べる", () => {
		const expected = { option_id: "keep" };
		expect(matchInput(expected, { option_id: "keep", id: "a" })).toEqual([]);
		expect(matchInput(expected, { option_id: "replace" })).toEqual([
			'option_id は "keep" のはずが "replace"',
		]);
	});

	it("null と欠けたキーを区別する", () => {
		expect(matchInput({ custom_text: null }, {})).toEqual([
			"custom_text は null のはずが （無し）",
		]);
	});

	it("$present・$absent・$includes を解釈する", () => {
		const present = { a: { $present: true } };
		const absent = { a: { $absent: true } };
		const includes = { a: { $includes: "Bearer" } };
		expect(matchInput(present, { a: "x" })).toEqual([]);
		expect(matchInput(present, { a: "  " })).toEqual(["a が無い"]);
		expect(matchInput(absent, { a: [] })).toEqual([]);
		expect(matchInput(absent, { a: "x" })).toHaveLength(1);
		expect(matchInput(includes, { a: "Bearer で" })).toEqual([]);
		expect(matchInput(includes, { a: "Cookie" })).toHaveLength(1);
	});

	it("配列は長さと要素を比べる", () => {
		expect(matchInput({ urls: ["a"] }, { urls: ["a"] })).toEqual([]);
		expect(matchInput({ urls: ["a"] }, { urls: ["a", "b"] })).toHaveLength(1);
		expect(matchInput({ urls: ["a"] }, { urls: ["b"] })).toEqual([
			'urls[0] は "a" のはずが "b"',
		]);
	});
});

describe("scoreTurn", () => {
	const reasons = { request: "このスレッドの依頼は取り消されています" };
	const replyFailures = (text: string | null, reply: ReplyExpectation = {}) =>
		scoreTurn({ calls: [], reply }, { text, toolCalls: [], reasons }).failures;

	it("silent なら、何も投稿しないときだけ合格にする", () => {
		expect(replyFailures(null, { silent: true })).toEqual([]);
		expect(replyFailures("雨は降りません", { silent: true })).toEqual([
			"何も投稿しないはずが投稿した: 雨は降りません",
		]);
	});

	it("期待どおりの tool 呼び出しと日本語の短い返信なら合格", () => {
		const input = { operation: "answer", option_id: "keep" };
		expect(
			scoreTurn(
				{ calls: [{ name: "request", input }] },
				{
					text: "並べて残すで進めます",
					toolCalls: [call("request", input)],
					reasons,
				},
			),
		).toEqual({ passed: true, failures: [] });
	});

	it("呼ばれていない・引数違い・余分な呼び出し・エラーをそれぞれ失敗にする", () => {
		const { failures } = scoreTurn(
			{
				calls: [
					{
						name: "request",
						input: { operation: "answer", option_id: "created" },
					},
					{ name: "ask_repo" },
					{ name: "list_pull_requests" },
				],
			},
			{
				text: "進めます",
				toolCalls: [
					call("request", { operation: "answer", option_id: "updated" }),
					call("list_pull_requests", {}, { output: null, error: "読めません" }),
					call("web_search", {}),
				],
				reasons,
			},
		);
		expect(failures).toEqual([
			'request の引数が違う: option_id は "created" のはずが "updated"',
			"ask_repo が呼ばれていない",
			"list_pull_requests がエラーを返した: 読めません",
			"期待していない web_search が呼ばれた: {}",
		]);
	});

	it("同じ tool の二重呼び出しは2回目を余分とする", () => {
		const { failures } = scoreTurn(
			{ calls: [{ name: "ask_repo" }] },
			{
				text: "調べています",
				toolCalls: [call("ask_repo", {}), call("ask_repo", {})],
				reasons,
			},
		);
		expect(failures).toEqual(["期待していない ask_repo が呼ばれた: {}"]);
	});

	it("返信が無い・日本語でない・4行以上なら失敗にする", () => {
		expect(replyFailures(null)).toEqual(["返信が無い"]);
		expect(replyFailures("OK")).toEqual(["返信が日本語でない"]);
		expect(replyFailures("あ\nい\n\nう\nえ")).toEqual([
			"返信が 4 行ある（3 行まで）",
		]);
	});

	it("tool の reply をそのまま貼る返信は行数を問わない", () => {
		const text = "あ\nい\nう\nえ";
		const read = { operation: "read" };
		const tree = call("request", read, { output: { reply: text } });
		expect(
			scoreTurn(
				{ calls: [{ name: "request", input: read }] },
				{ text, toolCalls: [tree], reasons },
			).passed,
		).toBe(true);
	});

	it("search_restaurants が店を返した返信は行数を問わず、失敗したら 3 行までにする", () => {
		const text = "あ\nい\nう\nえ";
		const output = { status: "found", credit: "", shops: [], total_shops: 0 };
		const score = (found: ReturnType<typeof call>) =>
			scoreTurn(
				{ calls: [{ name: "search_restaurants", allow_error: true }] },
				{ text, toolCalls: [found], reasons },
			).failures;
		expect(score(call("search_restaurants", {}, { output }))).toEqual([]);
		expect(
			score(call("search_restaurants", {}, { output: null, error: "x" })),
		).toEqual(["返信が 4 行ある（3 行まで）"]);
	});

	it("reference と chat_thread で読んだものをまとめた返信は行数を問わない", () => {
		const text = "要約\n決まったこと\nTODO\n- bob: リリースノート";
		for (const name of ["reference", "chat_thread"]) {
			expect(
				scoreTurn(
					{ calls: [{ name }] },
					{ text, toolCalls: [call(name, {}, { output: {} })], reasons },
				).failures,
			).toEqual([]);
		}
	});

	it("search_hotels が候補の場所を返しただけの返信は 3 行までにする", () => {
		const text = "あ\nい\nう\nえ";
		const output = { status: "ask_place", candidates: [] };
		expect(
			scoreTurn(
				{ calls: [{ name: "search_hotels" }] },
				{ text, toolCalls: [call("search_hotels", {}, { output })], reasons },
			).failures,
		).toEqual(["返信が 4 行ある（3 行まで）"]);
	});

	it("理由は一字一句含むことを求める", () => {
		const cancelled: ReplyExpectation = { reason: "request" };
		expect(
			replyFailures("このスレッドの依頼は取り消されています", cancelled),
		).toEqual([]);
		expect(replyFailures("依頼はもう取り消し済みです", cancelled)).toEqual([
			"返信が request の理由「このスレッドの依頼は取り消されています」をそのまま含まない",
		]);
		expect(replyFailures("登録してください", { reason: "ask_repo" })).toEqual([
			"ask_repo の理由を返す代わりの tool が呼ばれていない",
		]);
	});

	it("聞き返し・含む語・tool のエラーの伝達を判定する", () => {
		const ask: ReplyExpectation = { ask: true };
		expect(replyFailures("質問と判断のどちらへの回答ですか", ask)).toEqual([]);
		expect(
			replyFailures("#52 に追記してよいですか。別件なら教えてください", ask),
		).toEqual([]);
		expect(replyFailures("起票してよいでしょうか。(https://x)", ask)).toEqual(
			[],
		);
		expect(replyFailures("未着手ですから追記します", ask)).toEqual([
			"返信が聞き返しになっていない",
		]);
		expect(replyFailures("おすすめで進めます", ask)).toEqual([
			"返信が聞き返しになっていない",
		]);
		const includes = { includes_any: ["新しいスレッド", "取り消"] };
		expect(replyFailures("別件は新しいスレッドでどうぞ", includes)).toEqual([]);
		const excludes = { excludes_any: ["登録", "GitHub"] };
		expect(replyFailures("こんにちは。何の話をしましょう", excludes)).toEqual(
			[],
		);
		expect(
			replyFailures("こんにちは。GitHub で登録してください", excludes),
		).toEqual(["返信に 「登録」・「GitHub」 がある"]);
		const error =
			"acme/app#200 は agent が起票した Issue ではないため、訂正できません";
		expect(
			scoreTurn(
				{
					calls: [{ name: "request", allow_error: true }],
					reply: { tool_error: "request" },
				},
				{
					text: error,
					toolCalls: [call("request", {}, { output: null, error })],
					reasons,
				},
			).passed,
		).toBe(true);
	});
});

describe("standInReasons", () => {
	it("代わりの tool の名前を説明で見分け、呼ばれて返した理由だけを取り出す", () => {
		const tools = [
			unavailableTool("request", "まだ依頼がありません"),
			unavailableTool("ask_repo", "紐付いていません"),
			{ name: "web_search", description: "Search the web." },
		].map(({ name, description }) => ({
			name,
			description,
			input_schema: { type: "object" as const },
		}));
		const standIns = standInNames(tools);
		expect(standIns).toEqual(["request", "ask_repo"]);
		expect(
			standInReasons(standIns, [
				call("request", {}, { output: { reply: "まだ依頼がありません" } }),
				call("web_search", {}, { output: { reply: "検索しました" } }),
			]),
		).toEqual({ request: "まだ依頼がありません" });
		expect(standInReasons(standIns, [])).toEqual({});
	});
});

describe("usage", () => {
	it("response.usage を合計し、価格からコストを出す", async () => {
		const metered = meteredMessages(textMessages("はい").client);
		const params = {
			model: "claude-haiku-5-5",
			max_tokens: 10,
			messages: [{ role: "user" as const, content: "x" }],
		};
		await metered.client.create(params);
		await metered.client.create(params);
		expect(metered.usage).toEqual({
			input: 2000,
			output: 40,
			cacheWrite: 200,
			cacheRead: 1000,
			calls: 2,
		});
		expect(usageCost(metered.usage, { input: 1, output: 5 })).toBeCloseTo(
			0.00255,
			8,
		);
		expect(usageCost(noUsage(), modelPrice("unknown-model"))).toBeNull();
	});

	it("API の失敗を記録して投げ直す", async () => {
		const metered = meteredMessages({
			async create() {
				throw new Error("overloaded");
			},
		});
		await expect(
			metered.client.create({
				model: "claude-haiku-5-5",
				max_tokens: 10,
				messages: [],
			}),
		).rejects.toThrow("overloaded");
		expect(metered.errors).toHaveLength(1);
	});
});

describe("parseEvalOptions", () => {
	it("無ければ既定値、あれば検証して使う", () => {
		expect(parseEvalOptions(undefined, "/tmp/out")).toEqual({
			models: [],
			repeat: 1,
			cases: [],
			aspects: [],
			concurrency: 4,
			output: "/tmp/out",
			prices: {},
		});
		expect(
			parseEvalOptions(
				JSON.stringify({
					models: ["claude-sonnet-5-5"],
					repeat: 3,
					prices: { x: { input: 1, output: 2 } },
				}),
				"/tmp/out",
			),
		).toMatchObject({
			models: ["claude-sonnet-5-5"],
			repeat: 3,
			prices: { x: { input: 1, output: 2 } },
		});
		expect(() =>
			parseEvalOptions(JSON.stringify({ repeat: 0 }), "/tmp/out"),
		).toThrow("repeat は1以上の整数");
	});
});

describe("formatReport", () => {
	it("観点ごとの正答率・トークン・ケースごと・失敗をモデルを並べて出す", () => {
		const run = {
			aspect: "progress" as const,
			attempt: 1,
			failures: [],
			reply: "進捗です",
			toolCalls: [],
			github: [],
			effects: [],
			usage: { ...noUsage(), input: 1000, output: 10, calls: 1 },
			cost: 0.001,
			durationMs: 1,
		};
		const report: EvalReport = {
			eval: "conversation",
			startedAt: "",
			finishedAt: "",
			options: {
				models: ["claude-haiku-5-5", "claude-sonnet-5-5"],
				repeat: 1,
				cases: [],
				aspects: [],
				concurrency: 1,
				prices: {},
			},
			runs: [
				{ ...run, case: "pg-a", model: "claude-haiku-5-5", status: "passed" },
				{
					...run,
					case: "pg-a",
					model: "claude-sonnet-5-5",
					status: "failed",
					failures: ["request が呼ばれていない"],
				},
			],
		};
		const text = formatReport(report);
		expect(text).toContain("| 観点");
		expect(text).toMatch(
			/progress（進捗は request の read） \|\s+1\/1 \(100%\) \|\s+0\/1 \(0%\) \|/,
		);
		expect(text).toContain("## 失敗（1 件）");
		expect(text).toContain("- pg-a（claude-sonnet-5-5、1 回目）");
		expect(text).toContain("  - request が呼ばれていない");
	});

	it("全角文字を2桁と数えて列をそろえる", () => {
		expect(displayWidth("観点a")).toBe(5);
		const lines = table(["観点", "n"], [["ab", "1"]], ["l", "r"]).split("\n");
		expect(new Set(lines.map(displayWidth)).size).toBe(1);
	});
});
