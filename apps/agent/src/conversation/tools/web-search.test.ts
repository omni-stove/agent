import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import type { ResearchStarter } from "../../research/starter";
import type { ModelTokens, ToolContext } from "../../types";
import {
	XSearchError,
	type XSearcher,
	type XSearchUsage,
} from "../../x-search/client";
import type { MessagesClient } from "../conversation";
import { ToolError, toolErrorMessage } from "../errors";
import { PageSources } from "./web-page-read";
import { webSearchTool } from "./web-search";

const context = {
	locale: "ja",
	timeZone: "Asia/Tokyo",
} as unknown as ToolContext;

/** A Messages API response that stopped for `stopReason` with `text` as its only content. */
function response(
	stopReason: Anthropic.Messages.StopReason,
	text = "",
): Anthropic.Messages.Message {
	return {
		content: text === "" ? [] : [{ type: "text", text, citations: null }],
		stop_reason: stopReason,
	} as unknown as Anthropic.Messages.Message;
}

/** What `read` reads with: no page in the sources, and a reader that must not be reached. */
function noPages() {
	return {
		reader: {
			read: async () => {
				throw new Error("not read");
			},
		},
		sources: new PageSources(),
		blockedHosts: [],
	};
}

function tool(create: MessagesClient["create"]) {
	return webSearchTool({
		messages: { create },
		onResponse: () => {},
		pages: noPages(),
	});
}

/** What the conversation does with the {@link ToolError} `promise` rejects with. */
async function told(promise: Promise<unknown>) {
	const error = await promise.catch((thrown: unknown) => thrown);
	expect(error).toBeInstanceOf(ToolError);
	return toolErrorMessage(error, "ja");
}

describe("web_search", () => {
	it("検索の API が失敗すれば、待ってやり直すよう、そのまま投稿させる", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const search = tool(async () => {
			throw new Anthropic.InternalServerError(
				500,
				undefined,
				"overloaded",
				new Headers(),
			);
		});

		expect(await told(search.run({ question: "x" }, context))).toEqual({
			message: "Web 検索に失敗しました。しばらくしてからやり直してください",
			expected: true,
			final: true,
		});
		vi.restoreAllMocks();
	});

	it("検索するモデルが断れば、その旨をそのまま投稿させる", async () => {
		const search = tool(async () => response("refusal"));

		expect(await told(search.run({ question: "x" }, context))).toEqual({
			message: "この内容は Web で調べられませんでした",
			expected: true,
			final: true,
		});
	});

	it("X の検索も裏で調べる依存も渡さなければ、schema は answer と read の operation と question と url だけ", () => {
		const search = tool(async () => response("end_turn"));

		expect(search.description).not.toContain("X");
		expect(search.description).toContain("operation read");
		expect(search.inputSchema).toEqual({
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: ["answer", "read"],
					description: expect.any(String),
				},
				question: {
					type: "string",
					description:
						"What to find out, as one self-contained question with whatever in the thread tells apart who or what is meant.",
				},
				url: { type: "string", description: expect.any(String) },
			},
			required: ["operation"],
			additionalProperties: false,
		});
	});

	it("operation を省けば answer として調べる", async () => {
		const create = vi.fn(async () => response("end_turn", "答え"));

		expect(await tool(create).run({ question: "x" }, context)).toEqual({
			answer: "答え",
			sources: [],
		});
		expect(create).toHaveBeenCalledOnce();
	});

	it("X の検索を渡さなければ、source に x が来ても Web を調べる", async () => {
		const create = vi.fn(async () => response("end_turn", "答え"));
		const search = tool(create);

		const output = await search.run({ question: "x", source: "x" }, context);

		expect(create).toHaveBeenCalledOnce();
		expect(output).toEqual({ answer: "答え", sources: [] });
	});

	it("答えが見つからなければ、問いを変えられるようモデルに返す", async () => {
		const search = tool(async () => response("end_turn"));

		expect(await told(search.run({ question: "x" }, context))).toEqual({
			message: "Web 検索で答えが見つかりませんでした",
			expected: true,
			final: false,
		});
	});
});

const X_USAGE: XSearchUsage = {
	model: "grok-4-1-fast-reasoning",
	inputTokens: 1000,
	cachedInputTokens: 100,
	outputTokens: 200,
	toolCalls: 2,
	costUsd: 0.01,
};

/** `web_search` with an X search that answers with `search`, and the tokens it reported. */
function toolWithX(search: XSearcher["search"]) {
	const create = vi.fn(async () => response("end_turn", "Web の答え"));
	const usages: ModelTokens[] = [];
	const searcher = { search: vi.fn(search) };
	return {
		tool: webSearchTool({
			messages: { create },
			onResponse: () => {},
			pages: noPages(),
			x: { searcher, onUsage: (tokens) => usages.push(tokens) },
		}),
		create,
		searcher,
		usages,
	};
}

describe("web_search の source: x", () => {
	it("X の検索を渡せば、schema と説明に source と期間とアカウントを出す", () => {
		const { tool: search } = toolWithX(async () => ({
			answer: "",
			citations: [],
			usage: null,
		}));

		expect(search.description).toContain("X");
		expect(search.inputSchema.properties).toMatchObject({
			question: { type: "string" },
			source: { type: "string", enum: ["web", "x"] },
			from: { type: "string" },
			to: { type: "string" },
			handles: { type: "array" },
		});
		expect(search.inputSchema.required).toEqual(["operation"]);
	});

	it("source を省けば Web を調べる", async () => {
		const {
			tool: search,
			create,
			searcher,
		} = toolWithX(async () => ({
			answer: "X の答え",
			citations: [],
			usage: null,
		}));

		const output = await search.run({ question: "q" }, context);

		expect(output).toMatchObject({ answer: "Web の答え" });
		expect(create).toHaveBeenCalledOnce();
		expect(searcher.search).not.toHaveBeenCalled();
	});

	it("source が x なら、期間とアカウントを付けて X を調べ、API の引用だけを出典にしてトークンを記録に回す", async () => {
		const {
			tool: search,
			create,
			searcher,
			usages,
		} = toolWithX(async () => ({
			answer: "https://x.com/mallory/status/9 によると上々。",
			citations: [{ url: "https://x.com/alice/status/1", title: null }],
			usage: X_USAGE,
		}));

		const output = await search.run(
			{
				question: "評判は？",
				source: "x",
				from: "2026-12-01",
				to: "2026-12-15",
				handles: ["@alice"],
			},
			context,
		);

		expect(create).not.toHaveBeenCalled();
		expect(searcher.search).toHaveBeenCalledWith({
			question: "評判は？",
			from: "2026-12-01",
			to: "2026-12-15",
			handles: ["@alice"],
		});
		expect(output).toEqual({
			answer: "https://x.com/mallory/status/9 によると上々。",
			sources: [{ url: "https://x.com/alice/status/1", title: null }],
		});
		expect(search.pageSources?.(output)).toEqual([
			"https://x.com/alice/status/1",
		]);
		expect(usages).toEqual([
			{
				model: "grok-4-1-fast-reasoning",
				inputTokens: 900,
				outputTokens: 200,
				cacheReadTokens: 100,
				cacheWriteTokens: 0,
			},
		]);
	});

	it("引用が無ければ、確かめられなかったことを添えて返す", async () => {
		const { tool: search } = toolWithX(async () => ({
			answer: "上々らしい。",
			citations: [],
			usage: X_USAGE,
		}));

		const output = await search.run({ question: "q", source: "x" }, context);

		expect(output).toEqual({
			answer: "上々らしい。",
			sources: [],
			unverified:
				"X の検索は出典の投稿を返さなかったため、この答えは投稿で確かめられていません",
		});
	});

	it("答えが空なら、問いを変えられるようモデルに返す", async () => {
		const { tool: search } = toolWithX(async () => ({
			answer: "",
			citations: [],
			usage: X_USAGE,
		}));

		expect(
			await told(search.run({ question: "q", source: "x" }, context)),
		).toEqual({
			message: "X の検索で答えが見つかりませんでした",
			expected: true,
			final: false,
		});
	});

	it("条件が正しくなければ、直せるようモデルに返す", async () => {
		const { tool: search } = toolWithX(async () => {
			throw new XSearchError("bad_query", "from is after to");
		});

		const reply = await told(
			search.run({ question: "q", source: "x" }, context),
		);

		expect(reply).toMatchObject({ final: false });
		expect(reply.message).toContain("from is after to");
	});

	it("X の API が失敗すれば、待ってやり直すよう、そのまま投稿させる", async () => {
		const { tool: search } = toolWithX(async () => {
			throw new XSearchError("unavailable", null);
		});

		expect(
			await told(search.run({ question: "q", source: "x" }, context)),
		).toEqual({
			message: "X の検索に失敗しました。しばらくしてからやり直してください",
			expected: true,
			final: true,
		});
	});

	it("X 検索のモデルが断れば、その旨をそのまま投稿させる", async () => {
		const { tool: search } = toolWithX(async () => {
			throw new XSearchError("refused", null);
		});

		expect(
			await told(search.run({ question: "q", source: "x" }, context)),
		).toEqual({
			message: "この内容は X で調べられませんでした",
			expected: true,
			final: true,
		});
	});
});

/** `web_search` with background research that answers `start` with `outcome`. */
function toolWithResearch(
	outcome: Awaited<ReturnType<ResearchStarter["start"]>>,
	sources: ResearchStarter["sources"] = ["web"],
) {
	const create = vi.fn(async () => response("end_turn", "Web の答え"));
	const start = vi.fn<ResearchStarter["start"]>(async () => outcome);
	return {
		tool: webSearchTool({
			messages: { create },
			onResponse: () => {},
			pages: noPages(),
			research: { sources, start },
		}),
		create,
		start,
	};
}

describe("web_search の operation: research", () => {
	const accepted = {
		kind: "accepted",
		requestId: 1,
		reply: "次の 1 件を裏で調べます",
	} as const;

	it("裏で調べる依存を渡せば、schema と説明に research と topic と questions を出し、question を必須にしない", () => {
		const { tool: search } = toolWithResearch(accepted);

		expect(search.description).toContain("operation research");
		expect(search.inputSchema.properties).toMatchObject({
			operation: { type: "string", enum: ["answer", "read", "research"] },
			topic: { type: "string" },
			questions: {
				type: "array",
				minItems: 1,
				maxItems: 10,
				items: {
					type: "object",
					properties: { question: { type: "string" } },
					required: ["question"],
				},
			},
			question: { type: "string" },
		});
		expect(search.inputSchema.required).toEqual(["operation"]);
	});

	it("X を調べられるときだけ、質問ごとに source を選ばせる", () => {
		const web = toolWithResearch(accepted).tool.inputSchema.properties as {
			questions: { items: { properties: object } };
		};
		const withX = toolWithResearch(accepted, ["web", "x"]).tool.inputSchema
			.properties as { questions: { items: { properties: object } } };

		expect(web.questions.items.properties).not.toHaveProperty("source");
		expect(withX.questions.items.properties).toMatchObject({
			source: { type: "string", enum: ["web", "x"] },
		});
	});

	it("research なら、頼んだ人と topic と questions を渡し、調べている質問の一覧を reply で返す", async () => {
		const { tool: search, create, start } = toolWithResearch(accepted);
		const questions = [{ question: "A 社の月額は？" }];

		const output = await search.run(
			{ operation: "research", topic: "どこが安いか", questions },
			{
				...context,
				user: { platform: "slack", userId: "U1" },
			} as ToolContext,
		);

		expect(start).toHaveBeenCalledWith(
			{
				user: { platform: "slack", userId: "U1" },
				topic: "どこが安いか",
				questions,
			},
			"ja",
		);
		expect(create).not.toHaveBeenCalled();
		expect(output).toEqual({ reply: "次の 1 件を裏で調べます" });
		expect(search.pageSources?.(output)).toEqual([]);
	});

	it("operation を省けば、その場で調べて答える", async () => {
		const { tool: search, create, start } = toolWithResearch(accepted);

		const output = await search.run({ question: "q" }, context);

		expect(start).not.toHaveBeenCalled();
		expect(create).toHaveBeenCalledOnce();
		expect(output).toEqual({ answer: "Web の答え", sources: [] });
	});

	it("上限で断られたら、その理由をそのまま投稿させる", async () => {
		const { tool: search } = toolWithResearch({
			kind: "refused",
			reason: "上限です",
			final: true,
		});

		expect(
			await told(
				search.run(
					{ operation: "research", topic: "t", questions: [] },
					context,
				),
			),
		).toEqual({ message: "上限です", expected: true, final: true });
	});

	it("入力の誤りで断られたら、直せるようモデルに返す", async () => {
		const { tool: search } = toolWithResearch({
			kind: "refused",
			reason: "topic がありません",
			final: false,
		});

		expect(
			await told(
				search.run(
					{ operation: "research", topic: "", questions: [] },
					context,
				),
			),
		).toEqual({ message: "topic がありません", expected: true, final: false });
	});

	it("read なら、検索も裏の調べものもせず、投稿にあるリンクのページを読んで返す", async () => {
		const create = vi.fn();
		const start = vi.fn<ResearchStarter["start"]>();
		const sources = new PageSources();
		sources.add("これを要約して https://example.com/post");
		const read = vi.fn(async (url: string) => ({
			url,
			title: "記事",
			text: "本文",
			truncated: false,
		}));
		const search = webSearchTool({
			messages: { create },
			onResponse: () => {},
			pages: {
				reader: { read },
				sources,
				blockedHosts: ["agent.example"],
			},
			research: { sources: ["web"], start },
		});

		const output = await search.run(
			{ operation: "read", url: " https://example.com/post " },
			context,
		);

		expect(output).toEqual({
			url: "https://example.com/post",
			title: "記事",
			text: "本文",
			truncated: false,
		});
		expect(read).toHaveBeenCalledWith("https://example.com/post", {
			blockedHosts: ["agent.example"],
		});
		expect(search.pageSources?.(output)).toEqual([]);
		expect(create).not.toHaveBeenCalled();
		expect(start).not.toHaveBeenCalled();
	});

	it("answer で question が無ければ、書くようモデルに返す", async () => {
		const { tool: search, create } = toolWithResearch(accepted);

		expect(await told(search.run({}, context))).toEqual({
			message: "調べる質問 question を書いてください",
			expected: true,
			final: false,
		});
		expect(create).not.toHaveBeenCalled();
	});
});
