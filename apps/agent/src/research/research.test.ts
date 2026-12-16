import Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoticePayload, NoticePoster } from "../agents/thread-session";
import type { MessagesClient } from "../conversation/conversation";
import { fakeD1 } from "../d1.test-helper";
import { alice, bob, threadDatabase } from "../questions/thread.test-helper";
import type { ModelTokens } from "../types";
import type { XSearcher } from "../x-search/client";
import {
	BackgroundResearch,
	RESEARCH_DEADLINE_MS,
	RESEARCH_FINISH_KIND,
	RESEARCH_LIMIT_PER_PERSON,
	RESEARCH_QUESTION_KIND,
} from "./research";
import { D1ResearchRunLedger } from "./runs";
import { ResearchStore } from "./store";
import { RESEARCH_SUMMARY_MODEL } from "./summary";

const THREAD = "slack:C1:1.0";
const START = Date.UTC(2026, 11, 16, 1, 0);
const MINUTE = 60 * 1000;

type Params = Anthropic.Messages.MessageCreateParamsNonStreaming;

/** A search answer citing `url`, as the Messages API returns it. */
function found(text: string, url: string): Anthropic.Messages.Message {
	return {
		model: "claude-sonnet-5-5",
		content: [
			{
				type: "text",
				text,
				citations: [
					{
						type: "web_search_result_location",
						url,
						title: "page",
						cited_text: text,
						encrypted_index: "x",
					},
				],
			},
		],
		stop_reason: "end_turn",
		usage: {
			input_tokens: 100,
			output_tokens: 10,
			server_tool_use: { web_search_requests: 4 },
		},
	} as unknown as Anthropic.Messages.Message;
}

function written(text: string): Anthropic.Messages.Message {
	return {
		model: RESEARCH_SUMMARY_MODEL,
		content: [{ type: "text", text, citations: null }],
		stop_reason: "end_turn",
		usage: { input_tokens: 50, output_tokens: 20 },
	} as unknown as Anthropic.Messages.Message;
}

function overloaded(): never {
	throw new Anthropic.InternalServerError(
		500,
		undefined,
		"overloaded",
		new Headers(),
	);
}

/**
 * A Messages API that answers each question with `answers[question]` (a thrown error for `"fail"`) and writes the
 * summary with `summary`.
 */
function fakeMessages(
	answers: Record<string, string>,
	summary: () => Anthropic.Messages.Message = () =>
		written("A 社が最安です [1]"),
) {
	const requests: Params[] = [];
	const create = vi.fn(async (params: Params) => {
		requests.push(params);
		if (params.tools === undefined) {
			return summary();
		}
		const question = String(params.messages[0]?.content);
		const answer = answers[question];
		if (answer === undefined || answer === "fail") {
			overloaded();
		}
		return found(answer, `https://example.com/${encodeURIComponent(question)}`);
	});
	return { client: { create } satisfies MessagesClient, requests, create };
}

let now: number;
let scheduled: { at: number; payload: NoticePayload }[];
let posts: string[];
let usage: ModelTokens[];
let failPosts: number;

const poster: NoticePoster = {
	thread: async (markdown) => {
		if (failPosts > 0) {
			failPosts -= 1;
			throw new Error("chat is down");
		}
		posts.push(markdown);
	},
	channel: async () => {
		throw new Error("not expected");
	},
	posts: async () => {
		throw new Error("not expected");
	},
};

beforeEach(() => {
	now = START;
	scheduled = [];
	posts = [];
	usage = [];
	failPosts = 0;
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

function setup(
	messages: MessagesClient,
	options: { x?: XSearcher | null; d1?: ReturnType<typeof fakeD1> } = {},
) {
	const run = threadDatabase();
	const d1 = options.d1 ?? fakeD1();
	const store = new ResearchStore(run, () => now);
	const research = new BackgroundResearch({
		store,
		runs: new D1ResearchRunLedger(d1.db),
		threadId: THREAD,
		scheduleNotice: async (at, payload) => {
			scheduled.push({ at: at.getTime(), payload });
			return `schedule-${scheduled.length}`;
		},
		messages,
		x: options.x ?? null,
		locale: () => "ja",
		recordUsage: async (tokens) => {
			usage.push(...tokens);
		},
		now: () => now,
	});
	/** Delivers `payload` as the thread Agent does when its schedule wakes up. */
	const deliver = (payload: NoticePayload) =>
		payload.kind === RESEARCH_QUESTION_KIND
			? research.handleQuestion(payload, poster)
			: research.handleFinish(payload, poster);
	/** Delivers every scheduled notice due by now that was not delivered yet, in order. */
	const delivered = new Set<number>();
	const deliverDue = async () => {
		const due = [...scheduled.entries()]
			.filter(([index, { at }]) => at <= now && !delivered.has(index))
			.sort(([, a], [, b]) => a.at - b.at);
		for (const [index, { payload }] of due) {
			delivered.add(index);
			await deliver(payload);
		}
	};
	return { research, store, d1, deliver, deliverDue };
}

const QUESTIONS = [
	{ question: "A 社の月額は？" },
	{ question: "B 社の月額は？" },
	{ question: "C 社の月額は？" },
];

describe("start", () => {
	it("受け付けたら調べる質問の一覧をすぐ返し、質問ごとの通知と 30 分後の通知を予約する", async () => {
		const { client, create } = fakeMessages({});
		const { research } = setup(client);

		const outcome = await research.start(
			{ user: alice, topic: "どこが一番安いか", questions: QUESTIONS },
			"ja",
		);

		expect(outcome).toEqual({
			kind: "accepted",
			requestId: expect.any(Number),
			reply: [
				"次の 3 件を裏で調べます。全部終わるか 30 分たったら、まとめてこのスレッドに投稿します",
				"1. A 社の月額は？",
				"2. B 社の月額は？",
				"3. C 社の月額は？",
			].join("\n"),
		});
		expect(create).not.toHaveBeenCalled();
		expect(scheduled).toEqual([
			{
				at: START + RESEARCH_DEADLINE_MS,
				payload: { kind: RESEARCH_FINISH_KIND, requestId: 1 },
			},
			...[0, 1, 2].map((position) => ({
				at: START,
				payload: {
					kind: RESEARCH_QUESTION_KIND,
					requestId: 1,
					position,
					sources: ["web", "web", "web"],
				},
			})),
		]);
	});

	it("6 件目からは次の波として、前の波が終わったあとに予約する", async () => {
		const { client } = fakeMessages({});
		const { research } = setup(client);

		await research.start(
			{
				user: alice,
				topic: "t",
				questions: Array.from({ length: 7 }, (_, index) => ({
					question: `q${index}`,
				})),
			},
			"ja",
		);

		const times = scheduled
			.filter(({ payload }) => payload.kind === RESEARCH_QUESTION_KIND)
			.map(({ at }) => (at - START) / MINUTE);
		expect(times).toEqual([0, 0, 0, 0, 0, 6, 6]);
	});

	it("同じスレッドで調べものが動いている間は断る", async () => {
		const { client } = fakeMessages({});
		const { research } = setup(client);
		await research.start(
			{ user: alice, topic: "t", questions: QUESTIONS },
			"ja",
		);
		const before = scheduled.length;

		const outcome = await research.start(
			{ user: bob, topic: "t2", questions: QUESTIONS },
			"ja",
		);

		expect(outcome).toEqual({
			kind: "refused",
			reason:
				"このスレッドでは別の調べものがまだ動いています。そのまとめが投稿されてから、もう一度頼んでください",
			final: true,
		});
		expect(scheduled).toHaveLength(before);
	});

	it("1 人が 24 時間に頼めるのはスレッドをまたいで 5 件までで、24 時間より前の分は数えない", async () => {
		const { client } = fakeMessages({});
		const d1 = fakeD1();
		const insert = d1.sqlite.prepare(
			"INSERT INTO research_runs (platform, user_id, thread_id, request_id, created_at) VALUES ('slack', ?, ?, 1, ?)",
		);
		insert.run("U1", "slack:C9:old", START - 24 * 60 * MINUTE);
		for (let index = 1; index < RESEARCH_LIMIT_PER_PERSON; index++) {
			insert.run("U1", `slack:C9:${index}`, START - index * MINUTE);
		}
		insert.run("U2", "slack:C9:bob", START - MINUTE);
		const first = setup(client, { d1 });
		expect(
			(
				await first.research.start(
					{ user: alice, topic: "t", questions: QUESTIONS },
					"ja",
				)
			).kind,
		).toBe("accepted");
		const before = scheduled.length;

		const second = setup(client, { d1 });
		const outcome = await second.research.start(
			{ user: alice, topic: "t", questions: QUESTIONS },
			"ja",
		);

		expect(outcome).toEqual({
			kind: "refused",
			reason:
				"調べものを頼めるのは 1 人 24 時間に 5 件までなので、受け付けられませんでした。時間をおいてから頼んでください",
			final: true,
		});
		expect(scheduled).toHaveLength(before);
		expect(second.store.running()).toBeNull();
		expect(
			(
				await second.research.start(
					{ user: bob, topic: "t", questions: QUESTIONS },
					"ja",
				)
			).kind,
		).toBe("accepted");
	});

	it("予約に失敗したら依頼を取り消し、回数に数えない", async () => {
		const { client } = fakeMessages({});
		const d1 = fakeD1();
		const { research, store } = setup(client, { d1 });
		const failing = new BackgroundResearch({
			store,
			runs: new D1ResearchRunLedger(d1.db),
			threadId: THREAD,
			scheduleNotice: async () => {
				throw new Error("storage is down");
			},
			messages: client,
			x: null,
			locale: () => "ja",
			recordUsage: async () => {},
			now: () => now,
		});

		await expect(
			failing.start({ user: alice, topic: "t", questions: QUESTIONS }, "ja"),
		).rejects.toThrow("storage is down");

		expect(store.running()).toBeNull();
		expect(d1.sqlite.prepare("SELECT * FROM research_runs").all()).toEqual([]);
		expect(
			(
				await research.start(
					{ user: alice, topic: "t", questions: QUESTIONS },
					"ja",
				)
			).kind,
		).toBe("accepted");
	});

	it.each<[string, unknown, unknown, string]>([
		[
			"topic が無い",
			"",
			QUESTIONS,
			"全体で知りたいことを topic に書いてください",
		],
		[
			"質問が無い",
			"t",
			[],
			"questions には調べる質問を 1〜10 件入れてください",
		],
		[
			"質問が 11 件",
			"t",
			Array.from({ length: 11 }, () => ({ question: "q" })),
			"questions には調べる質問を 1〜10 件入れてください",
		],
		[
			"空の質問",
			"t",
			[{ question: "q" }, { question: " " }],
			"questions の 2 件目に質問 question がありません",
		],
		[
			"X の検索が無いのに X を選んだ",
			"t",
			[{ question: "q", source: "x" }],
			"questions の 1 件目は X で調べられません。source を web にしてください",
		],
	])(
		"%s入力は、直せるよう何も記録せずに断る",
		async (_, topic, questions, reason) => {
			const { client } = fakeMessages({});
			const { research, store } = setup(client);

			expect(
				await research.start({ user: alice, topic, questions }, "ja"),
			).toEqual({ kind: "refused", reason, final: false });
			expect(store.get(1)).toBeNull();
			expect(scheduled).toEqual([]);
		},
	);
});

describe("通知", () => {
	it("1 件が失敗しても、ほかの答えでまとめを書き、出典と答えの出なかった質問を添えて頼んだ人へ 1 回投稿する", async () => {
		const { client, requests } = fakeMessages({
			"A 社の月額は？": "A 社は月 1,000 円",
			"B 社の月額は？": "fail",
			"C 社の月額は？": "C 社は月 3,000 円",
		});
		const { research, store, deliverDue } = setup(client);
		await research.start(
			{ user: alice, topic: "どこが一番安いか", questions: QUESTIONS },
			"ja",
		);

		await deliverDue();

		expect(posts).toEqual([
			[
				"<@U1> 調べもの「どこが一番安いか」のまとめです",
				"",
				"A 社が最安です [1]",
				"",
				"*出典*",
				"[1] A 社の月額は？",
				`　https://example.com/${encodeURIComponent("A 社の月額は？")}`,
				"[2] B 社の月額は？",
				"　答えが出ませんでした（検索に失敗しました）",
				"[3] C 社の月額は？",
				`　https://example.com/${encodeURIComponent("C 社の月額は？")}`,
			].join("\n"),
		]);
		const searches = requests.filter((params) => params.tools !== undefined);
		expect(searches).toHaveLength(3);
		expect(searches[0]?.tools).toEqual([
			expect.objectContaining({ type: "web_search_20260209", max_uses: 10 }),
		]);
		const summary = requests.find((params) => params.tools === undefined);
		expect(summary?.model).toBe(RESEARCH_SUMMARY_MODEL);
		expect(String(summary?.messages[0]?.content)).toContain(
			"<no_answer>failed</no_answer>",
		);
		expect(store.get(1)?.status).toBe("done");
		expect(usage).toEqual([
			expect.objectContaining({
				model: "claude-sonnet-5-5",
				webSearchRequests: 4,
			}),
			expect.objectContaining({
				model: "claude-sonnet-5-5",
				webSearchRequests: 4,
			}),
			{
				model: RESEARCH_SUMMARY_MODEL,
				inputTokens: 50,
				outputTokens: 20,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		]);
	});

	it("同じ通知が 2 回届いても、まとめは 1 回だけ投稿し、検索も 1 回ずつしかしない", async () => {
		const { client, requests } = fakeMessages({
			"A 社の月額は？": "A",
			"B 社の月額は？": "B",
			"C 社の月額は？": "C",
		});
		const { research, deliver } = setup(client);
		await research.start(
			{ user: alice, topic: "t", questions: QUESTIONS },
			"ja",
		);
		const first = scheduled.find(
			({ payload }) => payload.kind === RESEARCH_QUESTION_KIND,
		);
		if (first === undefined) {
			throw new Error("no question notice");
		}

		await Promise.all([deliver(first.payload), deliver(first.payload)]);
		await deliver(first.payload);
		now = START + RESEARCH_DEADLINE_MS;
		for (const { payload } of [...scheduled]) {
			await deliver(payload);
		}

		expect(posts).toHaveLength(1);
		expect(
			requests.filter((params) => params.tools !== undefined),
		).toHaveLength(3);
	});

	it("30 分たったら、そこまでの答えでまとめ、残りは時間内に終わらなかったと書く", async () => {
		const answers = Object.fromEntries(
			Array.from({ length: 6 }, (_, index) => [
				`q${index + 1}`,
				`a${index + 1}`,
			]),
		);
		const { client } = fakeMessages(answers);
		const { research, store, deliverDue } = setup(client);
		await research.start(
			{
				user: alice,
				topic: "t",
				questions: Array.from({ length: 6 }, (_, index) => ({
					question: `q${index + 1}`,
				})),
			},
			"ja",
		);

		await deliverDue();
		expect(posts).toEqual([]);
		now = START + RESEARCH_DEADLINE_MS;
		const finish = scheduled.find(
			({ payload }) => payload.kind === RESEARCH_FINISH_KIND,
		);
		if (finish === undefined) {
			throw new Error("no finish notice");
		}
		await research.handleFinish(finish.payload, poster);

		expect(posts).toHaveLength(1);
		expect(posts[0]).toContain("[5] q5\n　https://example.com/q5");
		expect(posts[0]).toContain(
			"[6] q6\n　答えが出ませんでした（時間内に終わりませんでした）",
		);
		expect(store.questions(1).map(({ status }) => status)).toEqual([
			"answered",
			"answered",
			"answered",
			"answered",
			"answered",
			"failed",
		]);
		expect(store.get(1)?.status).toBe("done");

		await deliverDue();
		expect(posts).toHaveLength(1);
	});

	it("途中で落ちて running のまま残った質問は、時間をおいて取り直す", async () => {
		const { client } = fakeMessages({ q1: "a1" });
		const { research, store, deliver } = setup(client);
		await research.start(
			{ user: alice, topic: "t", questions: [{ question: "q1" }] },
			"ja",
		);
		store.claim(1, [0], now);
		const notice = scheduled.find(
			({ payload }) => payload.kind === RESEARCH_QUESTION_KIND,
		);
		if (notice === undefined) {
			throw new Error("no question notice");
		}

		await deliver(notice.payload);
		expect(posts).toEqual([]);
		const again = scheduled.at(-1);
		expect(again?.payload).toEqual(notice.payload);
		now = again?.at ?? now;
		await deliver(notice.payload);

		expect(posts).toHaveLength(1);
		expect(store.questions(1)[0]?.answer).toBe("a1");
	});

	it("全部失敗したら、失敗したと頼んだ人に知らせる", async () => {
		const { client, requests } = fakeMessages({});
		const { research, store, deliverDue } = setup(client);
		await research.start(
			{ user: alice, topic: "t", questions: QUESTIONS },
			"ja",
		);

		await deliverDue();

		expect(posts).toEqual([
			[
				"<@U1> 調べもの「t」は、どの質問にも答えが出ませんでした",
				"[1] A 社の月額は？",
				"　答えが出ませんでした（検索に失敗しました）",
				"[2] B 社の月額は？",
				"　答えが出ませんでした（検索に失敗しました）",
				"[3] C 社の月額は？",
				"　答えが出ませんでした（検索に失敗しました）",
			].join("\n"),
		]);
		expect(requests.some((params) => params.tools === undefined)).toBe(false);
		expect(store.get(1)?.status).toBe("failed");
	});

	it("まとめを書けなければ、質問ごとの答えをそのまま投稿する", async () => {
		const { client } = fakeMessages({ q1: "a1" }, overloaded);
		const { research, deliverDue } = setup(client);
		await research.start(
			{ user: alice, topic: "t", questions: [{ question: "q1" }] },
			"ja",
		);

		await deliverDue();

		expect(posts).toEqual([
			[
				"<@U1> 調べもの「t」のまとめを書けなかったので、質問ごとの答えをそのまま載せます",
				"",
				"*[1] q1*",
				"a1",
				"",
				"*出典*",
				"[1] q1",
				"　https://example.com/q1",
			].join("\n"),
		]);
	});

	it("投稿に失敗したら、まとめを書き直さずに時間をおいて投稿し直す", async () => {
		const { client, requests } = fakeMessages({ q1: "a1" });
		const { research, store, deliver } = setup(client);
		await research.start(
			{ user: alice, topic: "t", questions: [{ question: "q1" }] },
			"ja",
		);
		failPosts = 1;
		const notice = scheduled.find(
			({ payload }) => payload.kind === RESEARCH_QUESTION_KIND,
		);
		if (notice === undefined) {
			throw new Error("no question notice");
		}

		await deliver(notice.payload);
		expect(posts).toEqual([]);
		expect(store.get(1)?.status).toBe("running");
		const retry = scheduled.at(-1);
		expect(retry).toEqual({
			at: START + 5 * MINUTE,
			payload: { kind: RESEARCH_FINISH_KIND, requestId: 1, attempt: 1 },
		});
		now = retry?.at ?? now;
		await deliver(retry?.payload ?? { kind: "none" });

		expect(posts).toHaveLength(1);
		expect(
			requests.filter((params) => params.tools === undefined),
		).toHaveLength(1);
		expect(store.get(1)?.status).toBe("done");
	});

	it("X を選んだ質問は、その場より多い回数で X を調べる", async () => {
		const { client } = fakeMessages({});
		const search = vi.fn<XSearcher["search"]>(async () => ({
			answer: "X では好評",
			citations: [{ url: "https://x.com/a/status/1", title: null }],
			usage: null,
		}));
		const { research, deliverDue } = setup(client, { x: { search } });
		expect(research.sources).toEqual(["web", "x"]);
		await research.start(
			{
				user: alice,
				topic: "t",
				questions: [{ question: "評判は？", source: "x" }],
			},
			"ja",
		);

		await deliverDue();

		expect(search).toHaveBeenCalledWith(
			expect.objectContaining({ question: "評判は？", maxTurns: 8 }),
		);
		expect(posts[0]).toContain("[1] 評判は？\n　https://x.com/a/status/1");
	});
});
