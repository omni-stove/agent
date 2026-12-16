import type { AgentUsage } from "../planner/types";
import type {
	InvestigatorUsage,
	ModelTokens,
	ProposerUsage,
	ReleaseDemoUsage,
	WorkflowUsage,
} from "../types";
import { estimateCostUsd } from "./pricing";

// llm_usage.model is NOT NULL, and agent-run reports no model when it could not tell which one ran.
const UNKNOWN_MODEL = "unknown";

/** Where a planner or issue-worker run spent its usage, as {@link workflowUsage} takes it. */
export type WorkflowRun = Pick<
	WorkflowUsage,
	"source" | "threadId" | "repo" | "issueNumber" | "runId" | "runAttempt"
>;

/** Where a proposer run spent its usage, as {@link workflowUsage} takes it. */
export type ProposerRun = Pick<
	ProposerUsage,
	"source" | "threadId" | "repo" | "issueNumber" | "runId" | "runAttempt"
>;

/** Where a release-demo run spent its usage, as {@link workflowUsage} takes it. */
export type ReleaseDemoRun = Pick<
	ReleaseDemoUsage,
	"source" | "threadId" | "repo" | "issueNumber" | "runId" | "runAttempt"
>;

/** Where an investigator run spent its usage, as {@link workflowUsage} takes it. */
export type InvestigatorRun = Pick<
	InvestigatorUsage,
	"source" | "threadId" | "repo" | "issueNumber" | "runId" | "runAttempt"
>;

/**
 * Turns the `usage` a workflow sent (agent-usage.schema.json, from actions/agent-run) into the
 * {@link WorkflowUsage} (for the proposer, the {@link ProposerUsage}; for release-demo, the {@link ReleaseDemoUsage};
 * for the investigator, the {@link InvestigatorUsage}) that `UsageLedger.record` appends to `llm_usage`.
 *
 * A token count agent-run could not read is counted as 0 (Codex never reports cache writes). The cost is the
 * provider's when it reported one, else estimated from `MODEL_PRICES` (`null` for a model not listed there).
 *
 * @param run Where the usage was spent: the workflow, its repo and issue (none for the proposer, release-demo and
 *   investigator), its run ID (and attempt, when known), and the issue's thread (`null` when no thread has the issue,
 *   and for the proposer and release-demo; the question's thread for the investigator).
 * @returns The usage to record, or `null` when agent-run read neither a token count nor a cost, as nothing was
 *   spent that it could tell of.
 */
export function workflowUsage(
	usage: AgentUsage,
	run: WorkflowRun,
): WorkflowUsage | null;
export function workflowUsage(
	usage: AgentUsage,
	run: ProposerRun,
): ProposerUsage | null;
export function workflowUsage(
	usage: AgentUsage,
	run: ReleaseDemoRun,
): ReleaseDemoUsage | null;
export function workflowUsage(
	usage: AgentUsage,
	run: InvestigatorRun,
): InvestigatorUsage | null;
export function workflowUsage(
	usage: AgentUsage,
	run: WorkflowRun | ProposerRun | ReleaseDemoRun | InvestigatorRun,
):
	| WorkflowUsage
	| ProposerUsage
	| ReleaseDemoUsage
	| InvestigatorUsage
	| null {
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
	// Spreading a union of runs gives an object TypeScript cannot narrow back to either usage.
	return {
		...tokens,
		...run,
		costUsd: usage.cost_usd ?? estimateCostUsd(tokens),
	} as WorkflowUsage | ProposerUsage | ReleaseDemoUsage | InvestigatorUsage;
}
