import type { ThreadStore } from "../../questions/store";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
} from "../../types";
import { ToolError } from "../errors";
import {
	formatRequestTree,
	issueName,
	readRequestTree,
	type TreeIssue,
} from "./request-tree";

/** What `read_tree` returns to the model. */
export interface ReadTreeOutput {
	/** The list to post: one line per issue, the manual issues last under 「あなたの番」. */
	reply: string;
	parent_issue_url: string;
	/** Every issue of the request, the parent first, for answering follow-up questions about them. */
	issues: {
		issue: string;
		url: string;
		kind: TreeIssue["kind"];
		title: string | null;
		state: TreeIssue["state"];
		close_reason: TreeIssue["closeReason"];
		labels: string[];
		/** `<workflow> running` or `<workflow> expected` per run in flight. */
		runs: string[];
		/** The open issues it is "blocked by". */
		waiting_for: string[];
	}[];
}

/**
 * Builds the conversation tool `read_tree`, which reads how the thread's request is going: its parent issue
 * and sub-issues (state and close reason, labels, the planner or issue-worker runs in flight, the issues each
 * waits for), as read from GitHub and the run ledger at the time of the call. A request without children gives
 * the parent alone.
 *
 * The request is the thread's newest one that has a parent issue and is not cancelled. It only reads, so
 * anyone in the thread may call it. Register it in the turn's `ToolRegistry`.
 *
 * @param deps `store` is the thread's SQLite; `runs` the run ledger (D1's `runs`).
 */
export function readTreeTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	runs: IssueRunLookup;
}): ConversationTool<Record<string, never>, ReadTreeOutput> {
	return {
		name: "read_tree",
		description: [
			"Read how this thread's request is going on GitHub: its parent issue and child issues, each with its",
			"state, labels, the planner or issue worker running on it, and the issues it waits for. Call it when the",
			"user asks how this request is going (e.g. 「今どうなってる？」「どこまで進んだ？」) or before retrying a worker, to",
			"see which issue to name. After it succeeds, post `reply` as it is; use `issues` to answer follow-up",
			"questions.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run() {
			const request = deps.store.latestRequestWithIssue();
			if (request === null) {
				throw new ToolError("このスレッドには起票した依頼がありません");
			}
			const tree = await readRequestTree(deps, request);
			const all = [tree.parent, ...tree.children];
			return {
				reply: formatRequestTree(tree),
				parent_issue_url: tree.parent.url,
				issues: all.map((issue) => ({
					issue: issueName(request.repo, issue),
					url: issue.url,
					kind: issue.kind,
					title: issue.title,
					state: issue.state,
					close_reason: issue.closeReason,
					labels: issue.labels,
					runs: issue.runs.map((run) =>
						run.status === "expected"
							? `${run.workflow} expected`
							: `${run.workflow} running`,
					),
					waiting_for: issue.waitingFor.map((w) => issueName(request.repo, w)),
				})),
			};
		},
	};
}
