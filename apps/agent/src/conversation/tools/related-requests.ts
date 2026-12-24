import { WORKER_MODES } from "../../decisions/ci-gate";
import { withoutPlannerPlan } from "../../github/parent-issue";
import type {
	GitHubOperations,
	IssueCloseReason,
	IssueRunLookup,
	RepoName,
} from "../../types";
import type { RequestDirectory } from "../thread-directory";
import { issueName, MANUAL_LABEL } from "./request-tree";

/** How far back the requests of other threads are looked at. */
export const RELATED_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;
// Each candidate costs several GitHub calls while the user waits for the reply.
const MAX_CANDIDATES = 8;
// Every candidate's full body would go to the model on each new request; this much is enough to compare them.
const MAX_REQUEST_CHARS = 400;

/** Where one issue that does the work of a request stands. */
export type RelatedItemStage =
	/** Open, no worker running and no pull request: changing it now costs no work. */
	| "not_started"
	/** The issue worker is running on it (or about to). */
	| "running"
	/** A pull request that closes it is open. */
	| "pull_request_open"
	/** Left to a person (the planner's manual issue). */
	| "manual"
	| "done"
	| "dropped";

/** One issue that does the work of a related request: a child issue, or the parent itself when it has none. */
export interface RelatedItem {
	issue: string;
	url: string;
	title: string;
	stage: RelatedItemStage;
	/** The open pull requests that close it. */
	pull_requests: string[];
}

/** A request of another thread on the same repository, as `request`'s `open` shows it to the model. */
export interface RelatedRequest {
	/** The parent issue, as `#42`. */
	issue: string;
	url: string;
	title: string;
	/** The request as its requester wrote it, cut to a few hundred characters. */
	request: string;
	/** The thread the request was made in, or `null` if the issue does not name it. */
	thread_url: string | null;
	/**
	 * - `planning`: no issue to work on is filed yet (the planner is running or waits for answers).
	 * - `filed`: the plan is filed; see `items` for where each issue stands.
	 * - `done`: the parent issue was closed as completed.
	 * - `dropped`: the parent issue was closed otherwise (cancelled, not planned, a duplicate).
	 */
	stage: "planning" | "filed" | "done" | "dropped";
	/** Whether the planner is running on it now; only meaningful while `planning`. */
	planner_running: boolean;
	/** The issues that do the work, while `filed`; empty otherwise. */
	items: RelatedItem[];
}

/**
 * Lists the requests other threads filed on `repo` recently (see {@link RELATED_WINDOW_MS}), most recent first,
 * each with where it stands on GitHub: being planned, filed (and for each issue doing the work, whether it is
 * untouched, being worked on, has a pull request open, or is closed), done or dropped.
 *
 * `request`'s `open` calls it before filing a new request, so the model can tell whether the new one repeats or
 * overlaps one already under way, and what can still be changed. A request whose parent issue cannot be read
 * is left out.
 *
 * @param deps `directory` lists the candidates (D1's `threads` and `issue_links`); `runs` tells which issues a
 *   planner or issue worker is running on (D1's `runs`).
 * @param input `threadId` is the thread making the new request, whose own requests are left out; `now` is Unix
 *   epoch milliseconds.
 * @returns The requests, each as {@link RelatedRequest}; empty when there are none.
 * @throws If D1 cannot be read.
 * @feature request
 */
export async function findRelatedRequests(
	deps: {
		directory: RequestDirectory;
		github: GitHubOperations;
		runs: IssueRunLookup;
	},
	input: { repo: RepoName; threadId: string; now: number },
): Promise<RelatedRequest[]> {
	const candidates = await deps.directory.recentRequests({
		repo: input.repo,
		excludeThreadId: input.threadId,
		since: input.now - RELATED_WINDOW_MS,
		limit: MAX_CANDIDATES,
	});
	const found = await Promise.all(
		candidates.map(async (candidate) => {
			try {
				return await describeRequest(deps, input.repo, candidate.issueNumber);
			} catch (error) {
				console.warn(
					`could not read ${input.repo}#${candidate.issueNumber} as a related request`,
					error,
				);
				return null;
			}
		}),
	);
	return found.filter((request) => request !== null);
}

/**
 * Reads where the request of parent issue `repo`#`issueNumber` stands on GitHub, as {@link findRelatedRequests}
 * lists it. `request`'s `open` also calls it to check, just before filing a follow-up, that the request it follows
 * has no work left under way.
 *
 * @throws {GitHubError} If the parent issue or its sub-issues cannot be read.
 */
export async function describeRequest(
	deps: { github: GitHubOperations; runs: IssueRunLookup },
	repo: RepoName,
	issueNumber: number,
): Promise<RelatedRequest> {
	const parent = await deps.github.getIssue({ repo, issue: issueNumber });
	const { request, threadUrl } = splitBody(parent.body);
	const base = {
		issue: issueName(repo, parent),
		url: parent.url,
		title: parent.title,
		request,
		thread_url: threadUrl,
		planner_running: false,
		items: [],
	};
	if (parent.state === "closed") {
		return { ...base, stage: closedStage(parent.closeReason) };
	}
	const children = await deps.github.listSubIssues({
		repo,
		issue: issueNumber,
	});
	const work =
		children.length > 0
			? children.map((child) => ({
					...child,
					manual: child.labels.includes(MANUAL_LABEL),
				}))
			: hasWorkerLabel(parent.labels)
				? [{ ...parent, manual: false }]
				: [];
	if (work.length === 0) {
		const runs = await deps.runs.activeOn({ repo, issueNumber });
		return {
			...base,
			stage: "planning",
			planner_running: runs.some((run) => run.workflow === "planner"),
		};
	}
	const items = await Promise.all(
		work.map(async (issue): Promise<RelatedItem> => {
			const item = {
				issue: issueName(repo, issue),
				url: issue.url,
				title: issue.title,
				pull_requests: [] as string[],
			};
			if (issue.state === "closed") {
				return { ...item, stage: closedStage(issue.closeReason) };
			}
			if (issue.manual) {
				return { ...item, stage: "manual" };
			}
			const ref = { repo: issue.repo, issue: issue.number };
			const [runs, pulls] = await Promise.all([
				deps.runs.activeOn({ repo: issue.repo, issueNumber: issue.number }),
				deps.github.listOpenPullRequestsClosing(ref),
			]);
			const pullRequests = pulls.map((pull) => pull.url);
			const stage: RelatedItemStage = runs.some(
				(run) => run.workflow === "issue-worker",
			)
				? "running"
				: pullRequests.length > 0
					? "pull_request_open"
					: "not_started";
			return { ...item, stage, pull_requests: pullRequests };
		}),
	);
	return { ...base, stage: "filed", items };
}

/**
 * Returns whether none of `request`'s work is waiting to be done or being done: it is done or dropped, or filed
 * with every issue closed or left to a person. A follow-up filed without the planner then cannot collide with
 * work on the same code.
 */
export function workSettled(request: RelatedRequest): boolean {
	if (request.stage === "done" || request.stage === "dropped") {
		return true;
	}
	return (
		request.stage === "filed" &&
		request.items.every(
			(item) =>
				item.stage === "done" ||
				item.stage === "dropped" ||
				item.stage === "manual",
		)
	);
}

function closedStage(reason: IssueCloseReason | null): "done" | "dropped" {
	// GitHub shows an issue closed before it recorded reasons as completed.
	return reason === null || reason === "completed" ? "done" : "dropped";
}

function hasWorkerLabel(labels: readonly string[]): boolean {
	return labels.some((label) =>
		WORKER_MODES.some((mode) => mode.toLowerCase() === label.toLowerCase()),
	);
}

const THREAD_LINE = /\n---\n\n依頼のスレッド: (\S+)/;

/**
 * Splits a parent issue's body (see `parentIssueBody`) into the request as written, cut to
 * {@link MAX_REQUEST_CHARS}, and the thread's link (`null` when the body has none), for {@link RelatedRequest}.
 */
function splitBody(body: string): {
	request: string;
	threadUrl: string | null;
} {
	const text = withoutPlannerPlan(body);
	const match = THREAD_LINE.exec(text);
	const request = (match === null ? text : text.slice(0, match.index)).trim();
	const chars = [...request];
	return {
		request:
			chars.length <= MAX_REQUEST_CHARS
				? request
				: `${chars.slice(0, MAX_REQUEST_CHARS - 1).join("")}…`,
		threadUrl: match?.[1] ?? null,
	};
}
