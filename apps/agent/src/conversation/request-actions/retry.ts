import { WORKER_MODES } from "../../decisions/ci-gate";
import { GitHubError } from "../../github/errors";
import type { Locale } from "../../i18n/locale";
import type { ThreadStore } from "../../questions/store";
import type {
	GitHubOperations,
	IssueRunLookup,
	IssueState,
	PullRequestRef,
	RepoName,
	RequestEventLog,
	RequestRecord,
	SubIssue,
} from "../../types";
import { ToolError } from "../errors";
import { type RequestWords, requestWords } from "../tools/request-messages";
import { issueName, MANUAL_LABEL } from "../tools/request-tree";
import { accepted, type Checked, refused } from "./checked";

/** What {@link checkRetry} and {@link retry} need. */
export interface RetryDeps {
	/** The thread's SQLite. */
	store: ThreadStore;
	github: GitHubOperations;
	/** The run ledger (D1's `runs`). */
	runs: IssueRunLookup;
	/** Where the `retried` event is recorded. */
	events: RequestEventLog;
}

/** The issue {@link checkRetry} accepted. */
export interface RetryableIssue {
	/** The thread's request the issue belongs to. */
	request: RequestRecord & { issueNumber: number };
	/** The issue to start the worker on. */
	target: { repo: RepoName; number: number };
	issue: IssueState;
	/** The issue as the thread names it: `#12`, or `owner/name#12` in another repo. */
	name: string;
	/** The worker label to take off and put back on. */
	label: string;
}

/** What {@link retry} did. */
export interface RetryResult {
	name: string;
	issueUrl: string;
	label: string;
	/** The comments that wrote the instruction down: on the issue first, then on its open PRs. */
	commentUrls: string[];
	/** Whether an instruction was given. */
	instructed: boolean;
}

/** The heading of the comment that hands a retry's instruction to the worker. */
export const RETRY_HEADING = "## やり直しの指示";

/**
 * Tells, without writing anything, whether issue-worker can be started again on `issueNumber` now (see
 * {@link retry}). The request is the thread's one whose parent issue is `parentIssueNumber`, or when it is omitted
 * the thread's newest one that has a parent issue; it must not be cancelled. The issue
 * must be one of its sub-issues (the parent issue when it has none), open, carry a worker label (`bug` /
 * `implementation` / `prototype` / `security`; an issue still waiting for its "blocked by" has none) and have no
 * planner or issue-worker run in flight.
 *
 * @returns The issue and the label to use, or the reason it is refused in `input.locale`.
 * @throws The `GitHubError` of reading the issues, as is.
 * @feature change_request
 */
export async function checkRetry(
	deps: Pick<RetryDeps, "store" | "github" | "runs">,
	input: {
		issueNumber: number;
		repo?: RepoName;
		parentIssueNumber?: number;
		locale: Locale;
	},
): Promise<Checked<RetryableIssue>> {
	const words = requestWords(input.locale);
	const found =
		input.parentIssueNumber === undefined
			? deps.store.latestRequestWithIssue()
			: deps.store.requestForIssueNumber(input.parentIssueNumber);
	const parent = found?.issueNumber ?? null;
	if (found === null || parent === null || found.status === "cancelled") {
		return refused(words.noFiledRequest);
	}
	const request = { ...found, issueNumber: parent };
	const located = await targetOf(
		deps.github,
		words,
		request,
		input.issueNumber,
		input.repo,
	);
	if (!located.ok) {
		return located;
	}
	const target = { repo: located.repo, number: located.number };
	const name = issueName(request.repo, target);
	const ref = { repo: target.repo, issue: target.number };
	const [issue, runs] = await Promise.all([
		deps.github.getIssue(ref),
		deps.runs.activeOn({ repo: target.repo, issueNumber: target.number }),
	]);
	if (issue.state === "closed") {
		return refused(words.retryClosed(name));
	}
	const running = runs.find((run) => run.status === "running");
	if (running !== undefined) {
		return refused(
			words.retryRunning(
				name,
				running.workflow,
				`https://github.com/${running.repo}/actions/runs/${running.runId}`,
			),
		);
	}
	const expected = runs[0];
	if (expected !== undefined) {
		return refused(words.retryAwaitingStart(name, expected.workflow));
	}
	const label = issue.labels.find((l) =>
		WORKER_MODES.some((mode) => sameName(mode, l)),
	);
	if (label === undefined) {
		return refused(
			await missingLabelReason(deps.github, words, name, ref, issue.labels),
		);
	}
	return { ok: true, request, target, issue, name, label };
}

/**
 * Starts issue-worker again on a child issue of the thread's request (the parent issue when the request has no
 * children) by taking its worker label off and putting it back on, when {@link checkRetry} accepts it.
 *
 * An instruction, when given, is commented first on the issue and then on each open pull request that will close
 * it, where the worker reads it (`gh issue view` / `gh pr view`). A retry that put the label back on records a
 * `retried` event for the request, with the issue, the label and whether an instruction was given as `detail`.
 *
 * @param input `instruction` is what the user wants done differently, or `null` to only run it again; `login`
 *   the GitHub login of who asked; `threadId` the thread the event is recorded under.
 * @throws {ToolError} When it is refused, or GitHub fails part-way (naming what was done).
 * @feature change_request
 */
export async function retry(
	deps: RetryDeps,
	input: {
		issueNumber: number;
		/** The repo of `issueNumber`; when omitted, any repo of the request's sub-issues matches. */
		repo?: RepoName;
		/** The parent issue of the thread's request `issueNumber` belongs to; omitted for the newest request. */
		parentIssueNumber?: number;
		instruction: string | null;
		login: string;
		threadId: string;
		locale: Locale;
	},
): Promise<RetryResult> {
	const words = requestWords(input.locale);
	const { request, target, issue, name, label } = accepted(
		await checkRetry(deps, input),
	);
	const ref = { repo: target.repo, issue: target.number };
	const instruction = input.instruction?.trim() ?? "";
	const pulls: PullRequestRef[] =
		instruction === ""
			? []
			: await deps.github.listOpenPullRequestsClosing(ref);
	const commentUrls: string[] = [];
	let labelRemoved = false;
	try {
		if (instruction !== "") {
			const body = retryComment(instruction, input.login);
			commentUrls.push(
				(await deps.github.commentOnIssue({ ...ref, body })).url,
			);
			for (const pull of pulls) {
				commentUrls.push(
					(
						await deps.github.commentOnIssue({
							repo: pull.repo,
							issue: pull.number,
							body,
						})
					).url,
				);
			}
		}
		await deps.github.removeLabel({ ...ref, label });
		labelRemoved = true;
		await deps.github.addLabels({ ...ref, labels: [label] });
	} catch (error) {
		if (!(error instanceof GitHubError)) {
			throw error;
		}
		throw new ToolError(
			partialFailure(words, {
				name,
				label,
				commentUrls,
				labelRemoved,
				error,
			}),
			{ final: true },
		);
	}
	await deps.events.record({
		threadId: input.threadId,
		repo: request.repo,
		issueNumber: request.issueNumber,
		kind: "retried",
		detail: {
			issue: target.number,
			label,
			instructed: instruction !== "",
		},
	});
	return {
		name,
		issueUrl: issue.url,
		label,
		commentUrls,
		instructed: instruction !== "",
	};
}

/**
 * Finds `issueNumber` among the request's sub-issues, or the parent issue itself for a request without them.
 * A number found in more than one repo is taken from the request's repo. A refusal is written in `words`.
 */
async function targetOf(
	github: GitHubOperations,
	words: RequestWords,
	request: RequestRecord & { issueNumber: number },
	issueNumber: number,
	repo?: RepoName,
): Promise<Checked<{ repo: RepoName; number: number }>> {
	const parent = request.issueNumber;
	const children: SubIssue[] = await github.listSubIssues({
		repo: request.repo,
		issue: parent,
	});
	if (
		issueNumber === parent &&
		(repo === undefined || sameName(repo, request.repo))
	) {
		if (children.length > 0) {
			return refused(words.retryParentWithChildren(parent));
		}
		return { ok: true, repo: request.repo, number: parent };
	}
	const matches = children.filter(
		(child) =>
			child.number === issueNumber &&
			(repo === undefined || sameName(child.repo, repo)),
	);
	const match =
		matches.find((child) => sameName(child.repo, request.repo)) ?? matches[0];
	if (match === undefined) {
		return refused(words.retryOutsideRequest(issueNumber, parent));
	}
	return { ok: true, repo: match.repo, number: match.number };
}

async function missingLabelReason(
	github: GitHubOperations,
	words: RequestWords,
	name: string,
	ref: { repo: RepoName; issue: number },
	labels: readonly string[],
): Promise<string> {
	if (labels.some((label) => sameName(label, MANUAL_LABEL))) {
		return words.retryManual(name);
	}
	const waiting = (await github.listBlockedBy(ref)).filter(
		(blocker) => blocker.state === "open",
	);
	if (waiting.length > 0) {
		return words.retryBlocked(
			name,
			waiting.map((w) => issueName(ref.repo, w)),
		);
	}
	return words.retryNoWorkerLabel(name, WORKER_MODES);
}

function partialFailure(
	words: RequestWords,
	input: {
		name: string;
		label: string;
		commentUrls: readonly string[];
		labelRemoved: boolean;
		error: GitHubError;
	},
): string {
	const { name, label, commentUrls, labelRemoved, error } = input;
	if (labelRemoved) {
		return words.retryLabelNotPutBack(name, label, error.reason);
	}
	if (commentUrls.length > 0) {
		return words.retryAfterInstruction(commentUrls, error.reason);
	}
	return error.reason;
}

/**
 * Builds the comment that hands a retry's instruction to the worker.
 *
 * @param login The GitHub login of who asked, written without `@` so that asking does not notify them.
 */
export function retryComment(instruction: string, login: string): string {
	return [
		RETRY_HEADING,
		"",
		"次の指示を前提に続けてください。",
		"",
		instruction.trim(),
		"",
		`- 依頼者: ${login}`,
		"",
	].join("\n");
}

// GitHub treats label and repo names case-insensitively.
function sameName(a: string, b: string): boolean {
	return a.toLowerCase() === b.toLowerCase();
}
