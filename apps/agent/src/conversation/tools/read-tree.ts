import type { ThreadStore } from "../../questions/store";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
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
 * The request is the thread's newest one that has a parent issue and is not cancelled. It reads the repo, so
 * only a registered user may call it; an unregistered caller is refused. Register it in the turn's
 * `ToolRegistry`.
 *
 * @param deps `store` is the thread's SQLite; `users` the registry the caller is checked in; `runs` the run
 *   ledger (D1's `runs`).
 */
export function readTreeTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	runs: IssueRunLookup;
}): ConversationTool<Record<string, never>, ReadTreeOutput> {
	return {
		name: "read_tree",
		description: [
			"Read how this thread's request is going on GitHub: its parent issue and child issues, each with its state,",
			"labels, the planner or issue worker running on it, and the issues it waits for. Call it for progress",
			"questions about the request, and before retry when you do not know which issue is meant. Answer",
			"follow-up questions from `issues`.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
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
