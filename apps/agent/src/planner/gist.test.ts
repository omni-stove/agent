import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import type { MessagesClient } from "../conversation/conversation";
import { planGist } from "./gist";
import type { PlannerResult } from "./types";

const result: PlannerResult = {
	title: "README に eval の入口を足す",
	goal: "試運転のため題材は任されている。make eval-conversation の使い方をルートの README に書く",
	done_when: "README に eval の節があり、make eval-documents が書かれている",
	issues: [
		{
			key: "readme",
			label: "implementation",
			title: "README に eval の節を足す",
			task: "",
			check: "",
			files: ["README.md"],
			blocked_by: [],
			existing_issue: null,
		},
	],
	questions: [],
	decisions: [],
	constraints: [],
	investigation: { read_files: [], changed_files: [], notes: "" },
};

function answering(content: unknown[]): MessagesClient & {
	params: Anthropic.Messages.MessageCreateParamsNonStreaming[];
} {
	const params: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
	return {
		params,
		async create(request) {
			params.push(request);
			return {
				model: request.model,
				content,
				usage: { input_tokens: 10, output_tokens: 3 },
			} as unknown as Anthropic.Messages.Message;
		},
	};
}

describe("planGist", () => {
	it("計画を渡して返ってきた文を要約にし、使ったトークンを返す", async () => {
		const messages = answering([
			{ type: "text", text: " ルートの README に eval の節を足します。\n" },
		]);
		const gist = await planGist(messages, result, "ja");
		expect(gist.text).toBe("ルートの README に eval の節を足します。");
		expect(gist.usage).toEqual([
			{
				model: "claude-haiku-5-5",
				inputTokens: 10,
				outputTokens: 3,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			},
		]);
		expect(messages.params[0]?.messages[0]?.content).toEqual(
			expect.stringContaining(result.done_when),
		);
	});

	it("スレッドの言語で書くよう指示する", async () => {
		const japanese = answering([{ type: "text", text: "要約" }]);
		await planGist(japanese, result, "ja");
		expect(japanese.params[0]?.system).toContain("plain Japanese Markdown");

		const english = answering([{ type: "text", text: "A summary." }]);
		const gist = await planGist(english, result, "en");
		expect(english.params[0]?.system).toContain("plain English Markdown");
		expect(english.params[0]?.system).not.toContain("Japanese");
		expect(gist.text).toBe("A summary.");
	});

	it("文が返ってこなければ null にする", async () => {
		const gist = await planGist(answering([]), result, "ja");
		expect(gist.text).toBe(null);
	});

	it("API が失敗したら null にし、reject しない", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const gist = await planGist(
			{
				create: async () => {
					throw new Error("overloaded");
				},
			},
			result,
			"ja",
		);
		expect(gist).toEqual({ text: null, usage: [] });
	});
});
