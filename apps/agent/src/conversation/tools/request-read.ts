import type { ThreadStore } from "../../questions/store";
import type { ReferenceLedger } from "../../references/types";
import type {
	GitHubOperations,
	IssueRunLookup,
	ToolContext,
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

/** What `request`'s `read` returns to the model. */
export interface ReadRequestOutput {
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

/** What {@link readRequest} needs. */
export interface ReadRequestDeps {
	/** The thread's SQLite. */
	store: ThreadStore;
	github: GitHubOperations;
	/** The registry the caller is checked in. */
	users: UserRegistry;
	/** The run ledger (D1's `runs`). */
	runs: IssueRunLookup;
	/** The materials of the requests' parent issues. */
	ledger: ReferenceLedger;
}

/**
 * Reads how the thread's request is going, for `request`'s `read`: its parent issue and sub-issues (state and close
 * reason, labels, the planner or issue-worker runs in flight, the issues each waits for), as read from GitHub and
 * the run ledger at the time of the call, and the materials on its parent issue. A request without children gives
 * the parent alone.
 *
 * The request is the thread's newest one that has a parent issue and is not cancelled
 * (`ThreadStore.latestRequestWithIssue`). It reads the repo, so only a registered user may call it.
 *
 * @param context The call's user and locale.
 * @returns The list to post, the parent issue's URL, every issue of the request and the materials.
 * @throws {ToolError} As the final answer, when the caller is not registered or the thread has no filed request.
 * @feature request
 */
export async function readRequest(
	deps: ReadRequestDeps,
	context: ToolContext,
): Promise<ReadRequestOutput> {
	const actor = await checkRegistered(deps.users, context.user, context.locale);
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
}
