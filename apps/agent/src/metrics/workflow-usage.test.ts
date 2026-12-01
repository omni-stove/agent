import { describe, expect, it } from "vitest";
import type { AgentUsage } from "../planner/types";
import type { RepoName } from "../types";
import { workflowUsage } from "./workflow-usage";

const run = {
	source: "planner",
	threadId: "slack:C1:1700000000.000100",
	repo: "omni-stove/agent" as RepoName,
	issueNumber: 3,
	runId: "123",
} as const;

const claude: AgentUsage = {
	provider: "claude",
	model: "claude-sonnet-5-5",
	input_tokens: 1_000_000,
	output_tokens: 100_000,
	cache_read_input_tokens: 0,
	cache_creation_input_tokens: 0,
	cost_usd: 1.23,
	duration_ms: 1_000,
};

describe("workflowUsage", () => {
	it("provider が返したコストをそのまま使う", () => {
		expect(workflowUsage(claude, run)).toEqual({
			...run,
			model: "claude-sonnet-5-5",
			inputTokens: 1_000_000,
			outputTokens: 100_000,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			costUsd: 1.23,
		});
	});

	it("コストが無ければ単価表で概算する", () => {
		// sonnet-5-5 is $3 / $15 per million.
		expect(
			workflowUsage({ ...claude, cost_usd: null }, run)?.costUsd,
		).toBeCloseTo(4.5, 10);
	});

	it("Codex が返さないキャッシュ書き込みは 0 と数え、単価の無いモデルはコスト無しにする", () => {
		const codex: AgentUsage = {
			provider: "codex",
			model: "gpt-5-codex",
			input_tokens: 10,
			output_tokens: 20,
			cache_read_input_tokens: 30,
			cache_creation_input_tokens: null,
			cost_usd: null,
			duration_ms: null,
		};
		expect(workflowUsage(codex, run)).toMatchObject({
			model: "gpt-5-codex",
			cacheWriteTokens: 0,
			costUsd: null,
		});
	});

	it.each([null, ""])("モデルが分からなければ unknown にする (%j)", (model) => {
		expect(workflowUsage({ ...claude, model }, run)?.model).toBe("unknown");
	});

	it("トークン数もコストも取れなかった usage は記録しない", () => {
		expect(
			workflowUsage(
				{
					...claude,
					input_tokens: null,
					output_tokens: null,
					cache_read_input_tokens: null,
					cache_creation_input_tokens: null,
					cost_usd: null,
				},
				run,
			),
		).toBe(null);
	});
});
