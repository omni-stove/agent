import type { ThreadStore } from "../../questions/store";
import type { ReferenceLedger } from "../../references/types";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { requestWords } from "./request-messages";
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
	/** The materials on the parent issue, in the order the planner reads them. */
	materials: { title: string; url: string }[];
}

/**
 * Builds the conversation tool `read_tree`, which reads how the thread's request is going: its parent issue
 * and sub-issues (state and close reason, labels, the planner or issue-worker runs in flight, the issues each
 * waits for), as read from GitHub and the run ledger at the time of the call, and the materials on its parent
 * issue. A request without children gives the parent alone.
 *
 * The request is the thread's newest one that has a parent issue and is not cancelled. It reads the repo, so
 * only a registered user may call it; an unregistered caller is refused. Register it in the turn's
 * `ToolRegistry`.
 *
 * @param deps `store` is the thread's SQLite; `users` the registry the caller is checked in; `runs` the run
 *   ledger (D1's `runs`); `ledger` the materials of the requests' parent issues.
 * @feature read_tree
 */
export function readTreeTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	runs: IssueRunLookup;
	ledger: ReferenceLedger;
}): ConversationTool<Record<string, never>, ReadTreeOutput> {
	return {
		name: "read_tree",
		description: [
			"Read how this thread's request is going and what materials it has. Answer follow-up questions from",
			"`issues` and `materials`.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			const request = deps.store.latestRequestWithIssue();
			if (request === null || request.issueNumber === null) {
				throw new ToolError(requestWords(context.locale).noFiledRequest, {
					final: true,
				});
			}
			const { issueNumber } = request;
			const [tree, references] = await Promise.all([
				readRequestTree(deps, request),
				deps.ledger.list({ repo: request.repo, issueNumber }),
			]);
			const all = [tree.parent, ...tree.children];
			return {
				reply: formatRequestTree(tree, context.locale),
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
				materials: references.map(({ title, url }) => ({ title, url })),
			};
		},
	};
}
