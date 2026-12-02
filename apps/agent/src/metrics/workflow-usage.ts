import type { AgentUsage } from "../planner/types";
import type { ModelTokens, WorkflowUsage } from "../types";
import { estimateCostUsd } from "./pricing";

// llm_usage.model is NOT NULL, and agent-run reports no model when it could not tell which one ran.
const UNKNOWN_MODEL = "unknown";

/**
 * Turns the `usage` a workflow sent (agent-usage.schema.json, from actions/agent-run) into the
 * {@link WorkflowUsage} that `UsageLedger.record` appends to `llm_usage`.
 *
 * A token count agent-run could not read is counted as 0 (Codex never reports cache writes). The cost is the
 * provider's when it reported one, else estimated from `MODEL_PRICES` (`null` for a model not listed there).
 *
 * @param run Where the usage was spent: the workflow, its repo and issue, its run ID (and attempt, when known),
 *   and the issue's thread (`null` when no thread has the issue).
 * @returns The usage to record, or `null` when agent-run read neither a token count nor a cost, as nothing was
 *   spent that it could tell of.
 */
export function workflowUsage(
	usage: AgentUsage,
	run: Pick<
		WorkflowUsage,
		"source" | "threadId" | "repo" | "issueNumber" | "runId" | "runAttempt"
	>,
): WorkflowUsage | null {
	const counts = [
		usage.input_tokens,
		usage.output_tokens,
		usage.cache_read_input_tokens,
		usage.cache_creation_input_tokens,
	];
	if (counts.every((count) => count === null) && usage.cost_usd === null) {
		return null;
	}
	const tokens: ModelTokens = {
		model:
			usage.model === null || usage.model === "" ? UNKNOWN_MODEL : usage.model,
		inputTokens: usage.input_tokens ?? 0,
		outputTokens: usage.output_tokens ?? 0,
		cacheReadTokens: usage.cache_read_input_tokens ?? 0,
		cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
	};
	return {
		...tokens,
		...run,
		costUsd: usage.cost_usd ?? estimateCostUsd(tokens),
	};
}
