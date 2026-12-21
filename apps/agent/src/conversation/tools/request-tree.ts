import type { Locale } from "../../i18n/locale";
import type {
	GitHubOperations,
	IssueCloseReason,
	IssueRunLookup,
	LinkedIssue,
	RepoName,
	RequestRecord,
	RunRecord,
} from "../../types";
import { type RequestWords, requestWords } from "./request-messages";

/** The label the planner puts on the child left to the user. */
export const MANUAL_LABEL = "manual";

/** One issue of a request's tree, as `request`'s `read` lists it. */
export interface TreeIssue {
	repo: RepoName;
	number: number;
	url: string;
	/** `null` for the parent issue, whose title the tree does not read. */
	title: string | null;
	kind: "parent" | "child" | "manual";
	state: "open" | "closed";
	closeReason: IssueCloseReason | null;
	labels: string[];
	/** The planner and issue-worker runs in flight on the issue, oldest first. */
	runs: RunRecord[];
	/** The issues it is "blocked by" that are still open. */
	waitingFor: LinkedIssue[];
}

/** A request's parent issue and its sub-issues, as read from GitHub and the run ledger. */
export interface RequestTree {
	request: RequestRecord;
	parent: TreeIssue;
	/** The sub-issues in the order GitHub shows them, manual ones included; empty for a request without children. */
	children: TreeIssue[];
}

/**
 * Reads the tree of `request` (which must have a parent issue): the parent issue's state and labels, its
 * sub-issues with theirs, and for each issue the runs in flight and the open issues it waits for.
 *
 * @throws {GitHubError} If GitHub cannot be read.
 */
export async function readRequestTree(
	deps: { github: GitHubOperations; runs: IssueRunLookup },
	request: RequestRecord,
): Promise<RequestTree> {
	const issueNumber = request.issueNumber;
	if (issueNumber === null) {
		throw new Error(`request ${request.id} has no parent issue`);
	}
	const ref = { repo: request.repo, issue: issueNumber };
	const [parent, subIssues] = await Promise.all([
		deps.github.getIssue(ref),
		deps.github.listSubIssues(ref),
	]);
	const [parentNode, ...children] = await Promise.all([
		withProgress(deps, {
			repo: request.repo,
			number: issueNumber,
			url: parent.url,
			title: null,
			kind: "parent",
			state: parent.state,
			closeReason: parent.closeReason,
			labels: parent.labels,
		}),
		...subIssues.map((sub) =>
			withProgress(deps, {
				repo: sub.repo,
				number: sub.number,
				url: sub.url,
				title: sub.title,
				kind: sub.labels.includes(MANUAL_LABEL) ? "manual" : "child",
				state: sub.state,
				closeReason: sub.closeReason,
				labels: sub.labels,
			}),
		),
	]);
	return { request, parent: parentNode, children };
}

async function withProgress(
	deps: { github: GitHubOperations; runs: IssueRunLookup },
	issue: Omit<TreeIssue, "runs" | "waitingFor">,
): Promise<TreeIssue> {
	const [runs, blockers] = await Promise.all([
		deps.runs.activeOn({ repo: issue.repo, issueNumber: issue.number }),
		// A closed issue waits for nothing, and GitHub keeps its dependencies after it closes.
		issue.state === "closed"
			? Promise.resolve([])
			: deps.github.listBlockedBy({ repo: issue.repo, issue: issue.number }),
	]);
	return {
		...issue,
		runs,
		waitingFor: blockers.filter((blocker) => blocker.state === "open"),
	};
}

/**
 * Formats `tree` as the short list `request`'s `read` replies with, in `locale`: a heading for the request, one line per
 * issue (the parent first, then the children other than manual ones), and the manual issues last under
 * 「あなたの番」. Issues in the request's repo are written `#n`, others `owner/name#n`.
 *
 * @feature request
 */
export function formatRequestTree(tree: RequestTree, locale: Locale): string {
	const words = requestWords(locale);
	const { request, parent, children } = tree;
	const repo = request.repo;
	const lines = [
		words.treeHeading(
			`${repo}#${parent.number}`,
			words.statuses[request.status],
		),
	];
	lines.push(issueLine(words, repo, parent));
	for (const child of children.filter((c) => c.kind === "child")) {
		lines.push(issueLine(words, repo, child));
	}
	const manuals = children.filter((c) => c.kind === "manual");
	if (children.length > 0) {
		lines.push("");
		if (manuals.length === 0) {
			lines.push(words.yourTurnNone);
		} else {
			lines.push(words.yourTurn);
			for (const manual of manuals) {
				lines.push(issueLine(words, repo, manual));
			}
		}
	}
	return lines.join("\n");
}

function issueLine(
	words: RequestWords,
	repo: RepoName,
	issue: TreeIssue,
): string {
	const name =
		issue.kind === "parent"
			? words.treeParent(issueName(repo, issue))
			: `${issueName(repo, issue)} ${oneLine(issue.title ?? "")}`.trimEnd();
	const parts = [
		issue.state === "open"
			? "open"
			: issue.closeReason === null
				? "closed"
				: words.treeClosed(words.closeReasons[issue.closeReason]),
	];
	if (issue.labels.length > 0) {
		parts.push(words.treeLabels(issue.labels));
	}
	for (const run of issue.runs) {
		parts.push(runText(words, run));
	}
	if (issue.waitingFor.length > 0) {
		parts.push(
			words.treeWaitingFor(issue.waitingFor.map((w) => issueName(repo, w))),
		);
	}
	return `- ${name}: ${parts.join(" / ")}`;
}

function runText(words: RequestWords, run: RunRecord): string {
	if (run.status === "expected" || run.runId === null) {
		return words.treeRunExpected(run.workflow);
	}
	return words.treeRunRunning(
		run.workflow,
		`https://github.com/${run.repo}/actions/runs/${run.runId}`,
	);
}

/** `#n` for an issue in `repo`, `owner/name#n` otherwise (GitHub treats repo names case-insensitively). */
export function issueName(
	repo: RepoName,
	issue: { repo: RepoName; number: number },
): string {
	return issue.repo.toLowerCase() === repo.toLowerCase()
		? `#${issue.number}`
		: `${issue.repo}#${issue.number}`;
}

// Each issue is one line of the list.
function oneLine(text: string): string {
	return text.replace(/\s*\n\s*/g, " ").trim();
}
