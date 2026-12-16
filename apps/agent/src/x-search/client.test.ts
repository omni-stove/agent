import { afterEach, describe, expect, it, vi } from "vitest";
import {
	modelTokensOf,
	parseXSearchResponse,
	XAI_RESPONSES_API,
	XSearch,
	XSearchError,
	type XSearchQuery,
	xSearchFrom,
} from "./client";

const API_KEY = "xai-SecretKey0123456789";

function query(overrides: Partial<XSearchQuery> = {}): XSearchQuery {
	return {
		question: "新製品の評判は？",
		from: null,
		to: null,
		handles: [],
		...overrides,
	};
}

/** A Responses API answer whose text cites `annotations`, with the top-level `citations` given. */
function answer(
	text: string,
	options: { annotations?: unknown[]; citations?: unknown[] } = {},
) {
	return {
		id: "resp_1",
		model: "grok-4-1-fast-reasoning",
		status: "completed",
		output: [
			{ type: "custom_tool_call", name: "x_keyword_search", input: "{}" },
			{
				type: "message",
				role: "assistant",
				content: [
					{
						type: "output_text",
						text,
						annotations: options.annotations ?? [],
					},
				],
			},
		],
		citations: options.citations ?? [],
		usage: {
			input_tokens: 1200,
			input_tokens_details: { cached_tokens: 200 },
			output_tokens: 300,
			output_tokens_details: { reasoning_tokens: 100 },
			num_server_side_tools_used: 2,
			cost_in_usd_ticks: 123_000_000,
		},
	};
}

/** A fake xAI API that records each request and answers with `respond`. */
function fakeXai(respond: () => Response | Promise<Response>) {
	const requests: { url: string; init: RequestInit }[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push({ url: String(input), init: init ?? {} });
		return await respond();
	}) as typeof fetch;
	return { fetch: fetcher, requests };
}

function client(fake: ReturnType<typeof fakeXai>) {
	return new XSearch({
		apiKey: API_KEY,
		model: "grok-4-1-fast",
		fetch: fake.fetch,
	});
}

/** Everything a thrown error shows: its message, its stack, its fields and what was logged while it was thrown. */
async function exposed(
	promise: Promise<unknown>,
	logged: { mock: { calls: unknown[][] } }[],
): Promise<{ error: unknown; text: string }> {
	const error = await promise.catch((thrown: unknown) => thrown);
	const text = [
		String(error),
		error instanceof Error ? (error.stack ?? "") : "",
		JSON.stringify(error),
		error instanceof Error ? String(error.cause ?? "") : "",
		...logged.flatMap((spy) => spy.mock.calls.flat().map(String)),
	].join("\n");
	return { error, text };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("xSearchFrom", () => {
	it("キーかモデルが無ければ null を返す", () => {
		expect(xSearchFrom({ apiKey: undefined, model: "grok" })).toBeNull();
		expect(xSearchFrom({ apiKey: " ", model: "grok" })).toBeNull();
		expect(xSearchFrom({ apiKey: API_KEY, model: undefined })).toBeNull();
		expect(xSearchFrom({ apiKey: API_KEY, model: "grok" })).toBeInstanceOf(
			XSearch,
		);
	});
});

describe("XSearch.search", () => {
	it("X 検索のツールに期間とアカウントを付け、回数と出力に上限を付け、保存させずに問い合わせる", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const fake = fakeXai(() => Response.json(answer("答え")));

		await client(fake).search(
			query({
				from: "2026-12-01",
				to: "2026-12-15",
				handles: ["@xai", "openai", "xai"],
			}),
		);

		const [request] = fake.requests;
		expect(request.url).toBe(XAI_RESPONSES_API);
		expect(new Headers(request.init.headers).get("Authorization")).toBe(
			`Bearer ${API_KEY}`,
		);
		expect(request.init.signal).toBeInstanceOf(AbortSignal);
		const body = JSON.parse(String(request.init.body));
		expect(body).toMatchObject({
			model: "grok-4-1-fast",
			store: false,
			max_turns: expect.any(Number),
			max_output_tokens: expect.any(Number),
			tools: [
				{
					type: "x_search",
					from_date: "2026-12-01",
					to_date: "2026-12-15",
					allowed_x_handles: ["xai", "openai"],
				},
			],
		});
		expect(body.input.at(-1)).toEqual({
			role: "user",
			content: "新製品の評判は？",
		});
	});

	it("期間もアカウントも無ければ X 検索のツールだけを渡す", async () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		const fake = fakeXai(() => Response.json(answer("答え")));

		await client(fake).search(query());

		const body = JSON.parse(String(fake.requests[0].init.body));
		expect(body.tools).toEqual([{ type: "x_search" }]);
	});

	it.each([
		[{ from: "2026/12/01" }],
		[{ from: "2026-12-10", to: "2026-12-01" }],
		[{ handles: ["not a handle"] }],
		[{ handles: Array.from({ length: 11 }, (_, i) => `user${i}`) }],
	])(
		"条件が正しくなければ API を呼ばずに bad_query で投げる: %j",
		async (overrides) => {
			const fake = fakeXai(() => Response.json(answer("答え")));

			await expect(client(fake).search(query(overrides))).rejects.toMatchObject(
				{
					kind: "bad_query",
				},
			);
			expect(fake.requests).toHaveLength(0);
		},
	);

	it("答えの文と API の引用を返し、使ったトークンと費用をログに出す", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const fake = fakeXai(() =>
			Response.json(
				answer("評判は上々。", {
					annotations: [
						{
							type: "url_citation",
							url: "https://x.com/alice/status/1",
							title: "1",
							start_index: 0,
							end_index: 5,
						},
					],
					citations: [
						"https://x.com/alice/status/1",
						"https://x.com/bob/status/2",
					],
				}),
			),
		);

		const result = await client(fake).search(query());

		expect(result.answer).toBe("評判は上々。");
		expect(result.citations).toEqual([
			{ url: "https://x.com/alice/status/1", title: "1" },
			{ url: "https://x.com/bob/status/2", title: null },
		]);
		expect(result.usage).toEqual({
			model: "grok-4-1-fast-reasoning",
			inputTokens: 1200,
			cachedInputTokens: 200,
			outputTokens: 300,
			toolCalls: 2,
			costUsd: expect.closeTo(0.0123, 10),
		});
		const line = String(log.mock.calls.at(-1)?.[0]);
		expect(line).toContain("cost_usd=0.0123");
		expect(line).toContain("tool_calls=2");
	});

	it.each([
		[401, "unauthorized"],
		[403, "unauthorized"],
		[429, "rate_limited"],
		[400, "bad_request"],
		[503, "unavailable"],
	])(
		"%i なら %s で投げ、キーも認証ヘッダーもエラーとログに残さない",
		async (status, kind) => {
			const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
			const fake = fakeXai(() =>
				Response.json(
					{
						code: "x",
						error: `Incorrect API key provided: ${API_KEY}. Authorization: Bearer ${API_KEY}`,
					},
					{ status },
				),
			);

			const { error, text } = await exposed(client(fake).search(query()), [
				errorLog,
			]);

			expect(error).toBeInstanceOf(XSearchError);
			expect(error).toMatchObject({ kind });
			expect(text).not.toContain(API_KEY);
			expect(text).not.toContain("SecretKey");
			expect(text).toContain("Incorrect API key provided");
		},
	);

	it("届かなければ unreachable で投げ、元のエラーをキーごと残さない", async () => {
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		const fake = fakeXai(() => {
			throw new TypeError(`fetch failed with Authorization: Bearer ${API_KEY}`);
		});

		const { error, text } = await exposed(client(fake).search(query()), [
			errorLog,
		]);

		expect(error).toMatchObject({ kind: "unreachable" });
		expect((error as Error).cause).toBeUndefined();
		expect(text).not.toContain(API_KEY);
	});

	it("時間切れなら timeout で投げる", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const fake = fakeXai(() => {
			throw new DOMException("timed out", "TimeoutError");
		});

		await expect(client(fake).search(query())).rejects.toMatchObject({
			kind: "timeout",
		});
	});

	it("JSON でない答えなら invalid_response で投げる", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const fake = fakeXai(() => new Response("<html>", { status: 200 }));

		await expect(client(fake).search(query())).rejects.toMatchObject({
			kind: "invalid_response",
		});
	});
});

describe("parseXSearchResponse", () => {
	it("出典は API の引用だけから作り、答えの文に書かれた URL は出典にしない", () => {
		const result = parseXSearchResponse(
			answer(
				"https://x.com/mallory/status/9 によると上々。https://evil.example/ も参照。",
				{
					annotations: [
						{ type: "url_citation", url: "https://x.com/alice/status/1" },
						{ type: "file_citation", url: "https://x.com/file/1" },
						{ type: "url_citation", url: "javascript:alert(1)" },
					],
				},
			),
			"grok",
		);

		expect(result.citations).toEqual([
			{ url: "https://x.com/alice/status/1", title: null },
		]);
	});

	it("引用が無ければ出典を空で返す", () => {
		const result = parseXSearchResponse(
			answer("https://x.com/alice/status/1 で発表された。"),
			"grok",
		);

		expect(result.answer).toBe("https://x.com/alice/status/1 で発表された。");
		expect(result.citations).toEqual([]);
	});

	it("モデルが断れば refused で投げる", () => {
		expect(() =>
			parseXSearchResponse(
				{
					output: [
						{
							type: "message",
							content: [{ type: "refusal", refusal: "できません" }],
						},
					],
				},
				"grok",
			),
		).toThrow(expect.objectContaining({ kind: "refused" }));
	});

	it("失敗した応答や output の無い応答は invalid_response で投げる", () => {
		expect(() =>
			parseXSearchResponse(
				{ output: [], status: "failed", error: { message: "boom" } },
				"grok",
			),
		).toThrow(expect.objectContaining({ kind: "invalid_response" }));
		expect(() => parseXSearchResponse({}, "grok")).toThrow(
			expect.objectContaining({ kind: "invalid_response" }),
		);
	});
});

describe("modelTokensOf", () => {
	it("キャッシュから読んだ分を入力から除いて記録の形にする", () => {
		expect(
			modelTokensOf({
				model: "grok",
				inputTokens: 1200,
				cachedInputTokens: 200,
				outputTokens: 300,
				toolCalls: 2,
				costUsd: 0.01,
			}),
		).toEqual({
			model: "grok",
			inputTokens: 1000,
			outputTokens: 300,
			cacheReadTokens: 200,
			cacheWriteTokens: 0,
		});
	});
});
