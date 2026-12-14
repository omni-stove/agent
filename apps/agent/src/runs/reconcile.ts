import { GitHubError } from "../github/errors";
import type { Locale } from "../i18n/locale";
import { notStartedMessage, parentClosedMessage } from "../progress/messages";
import type {
	GitHubOperations,
	IssueThreadLink,
	IssueThreadLookup,
	ManualIssueWatch,
	RunLedger,
	RunRecord,
	ThreadGitHubEvent,
	WorkflowRunState,
} from "../types";

/** How often the reconciliation runs while {@link ReconcileReport.idle} is `false`, for `scheduleEvery`. */
export const RECONCILE_INTERVAL_SECONDS = 300;

/**
 * How long after the agent's label an `expected` run may take to start before the thread is told that the
 * workflow has not started. A runner normally picks a run up within a minute.
 */
export const START_DEADLINE_MS = 10 * 60 * 1000;

/** The `run_finished` event the reconciliation makes for a run GitHub reports completed. */
export type ReconciledRunFinished = Extract<
	ThreadGitHubEvent,
	{ kind: "run_finished" }
>;

/**
 * Something the reconciliation found for one of a thread's issues.
 *
 * - `run_finished`: a `running` run is completed on GitHub and is now `finished` in `runs`. Hand `event` to the
 *   thread as a GitHub App event (`receiveGitHubEvent`): the thread words the failure, and drops it when
 *   `workflow_run.completed` told the same attempt already.
 * - `message`: Markdown to post to the thread, written by `text` in the thread's language.
 *   - `not_started`: `workflow` did not start within {@link START_DEADLINE_MS} of the agent's label. Told once per
 *     label.
 *   - `parent_closed`: the manual issue `issue` was closed on GitHub, and the agent closed its parent issue.
 */
export type ReconcileNotice =
	| {
			kind: "run_finished";
			issue: IssueThreadLink;
			event: ReconciledRunFinished;
	  }
	| {
			kind: "message";
			reason: "not_started" | "parent_closed";
			issue: IssueThreadLink;
			text: (locale: Locale) => string;
	  };

/** The notices for one thread, in the order they were found. */
export interface ThreadNotices {
	/** The Chat SDK thread ID. */
	threadId: string;
	notices: ReconcileNotice[];
}

/** What one reconciliation found. */
export interface ReconcileReport {
	/** One entry per thread with something to tell; threads with nothing are left out. */
	threads: ThreadNotices[];
	/**
	 * Whether no run is left to look at ({@link RunLedger.activeCount} is 0 after the reconciliation), so that the
	 * caller can stop the schedule. `false` when the count could not be read, so that the schedule keeps going.
	 */
	idle: boolean;
	/** How many runs or manual issues could not be checked; each is checked again next time. */
	failures: number;
}

/** What {@link reconcile} reads and writes. */
export interface ReconcileDeps {
	/** D1's `runs` (`D1RunLedger`). */
	ledger: RunLedger;
	/** D1's `issue_links` and `threads` (`D1IssueThreadLookup`); `children` tells a manual issue's siblings. */
	links: Pick<IssueThreadLookup, "find" | "children">;
	/** D1's `issue_links` (`D1ManualIssueWatch`). */
	manuals: ManualIssueWatch;
	/** The agent App's `GitHubClient`. */
	github: Pick<GitHubOperations, "getWorkflowRun" | "getIssue" | "closeIssue">;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Checks what the webhooks may have missed against GitHub, and returns what to tell each thread. Called by the
 * ingress Agent every {@link RECONCILE_INTERVAL_SECONDS} while runs are active.
 *
 * - A `running` run that GitHub reports completed is made `finished` with its conclusion and attempt, and a
 *   `run_finished` notice is returned whatever the conclusion (the thread tells only failures). A run GitHub no
 *   longer has (404) is made `finished` without a conclusion, and nothing is told.
 * - An `expected` run whose label is {@link START_DEADLINE_MS} old or older gets a `not_started` message and is
 *   marked so that it is told once and no longer counts as active (see {@link RunLedger.markStalled}). If its
 *   issue is closed or gone from GitHub (404), it is marked the same way without a message: the user stopped it.
 * - A manual issue closed on GitHub whose parent issue is open and whose other children are all closed has its
 *   parent closed (`not_planned` if the manual issue was, else `completed`), with a `parent_closed` message. While
 *   a child is open, nothing is done and the manual issue is checked again. Once the parent is found closed, the
 *   manual issue is no longer checked; a manual issue or parent gone from GitHub (404) is dropped the same way.
 *
 * Runs and manual issues are checked one at a time; a failure of one (GitHub or D1) is logged and counted in
 * `failures`, and the rest are still checked. The state is written before the report is returned, so a notice the
 * caller fails to deliver is not found again; deliver each thread's notices independently.
 *
 * @throws If listing the active runs or the manual issues from D1 fails; nothing has been changed then.
 */
export async function reconcile(deps: ReconcileDeps): Promise<ReconcileReport> {
	const now = (deps.now ?? Date.now)();
	const runs = await deps.ledger.active();
	const manuals = await deps.manuals.unsettled();
	const found: ReconcileNotice[] = [];
	let failures = 0;
	for (const run of runs) {
		try {
			const notice = await reconcileRun(run, deps, now);
			if (notice !== null) {
				found.push(notice);
			}
		} catch (error) {
			failures += 1;
			console.error(
				`reconcile: checking ${run.workflow} run ${run.runId ?? "(expected)"} of ${run.repo}#${run.issueNumber} failed`,
				error,
			);
		}
	}
	for (const manual of manuals) {
		try {
			const notice = await reconcileManual(manual, deps);
			if (notice !== null) {
				found.push(notice);
			}
		} catch (error) {
			failures += 1;
			console.error(
				`reconcile: checking manual issue ${manual.repo}#${manual.issueNumber} failed`,
				error,
			);
		}
	}
	let idle = false;
	try {
		idle = (await deps.ledger.activeCount()) === 0;
	} catch (error) {
		console.error("reconcile: counting the active runs failed", error);
	}
	return { threads: byThread(found), idle, failures };
}

async function reconcileRun(
	run: RunRecord,
	deps: ReconcileDeps,
	now: number,
): Promise<ReconcileNotice | null> {
	if (run.status === "expected") {
		return reconcileExpected(run, deps, now);
	}
	if (run.status !== "running" || run.runId === null) {
		return null;
	}
	const runId = run.runId;
	let state: WorkflowRunState;
	try {
		state = await deps.github.getWorkflowRun({ repo: run.repo, runId });
	} catch (error) {
		if (!isNotFound(error)) {
			throw error;
		}
		await deps.ledger.finish({
			repo: run.repo,
			issueNumber: run.issueNumber,
			workflow: run.workflow,
			runId,
		});
		// Not told to the thread: no one there can act on a run that is gone.
		console.warn(
			`reconcile: run ${runId} of ${run.repo}#${run.issueNumber} is not on GitHub; taken as finished`,
		);
		return null;
	}
	if (state.status !== "completed" || state.conclusion === null) {
		return null;
	}
	const conclusion = state.conclusion;
	const link = await deps.links.find(run);
	const finished = await deps.ledger.finish({
		repo: run.repo,
		issueNumber: run.issueNumber,
		workflow: run.workflow,
		runId,
		runAttempt: state.runAttempt,
		conclusion,
	});
	// The ledger keeps a row that a later attempt's event moved on meanwhile; that attempt tells its own end.
	if (link === null || finished.status !== "finished") {
		return null;
	}
	return {
		kind: "run_finished",
		issue: link,
		event: {
			kind: "run_finished",
			deliveryId: `reconcile:${runId}:${state.runAttempt}`,
			repo: link.repo,
			issueNumber: link.issueNumber,
			workflow: run.workflow,
			runId,
			runAttempt: state.runAttempt,
			runUrl: state.url,
			conclusion,
		},
	};
}

async function reconcileExpected(
	run: RunRecord,
	deps: ReconcileDeps,
	now: number,
): Promise<ReconcileNotice | null> {
	const labeledAt = run.labeledAt;
	if (labeledAt === null || now - labeledAt < START_DEADLINE_MS) {
		return null;
	}
	// Looked up before marking: once marked, the run is not listed again, so a failed lookup would lose the notice.
	const link = await deps.links.find(run);
	const stopped = await isIssueStopped(run, deps);
	const marked = await deps.ledger.markStalled({ id: run.id, labeledAt });
	if (marked === null || stopped) {
		return null;
	}
	if (link === null) {
		console.warn(
			`reconcile: ${run.workflow} on ${run.repo}#${run.issueNumber} has not started, but the issue has no thread`,
		);
		return null;
	}
	return {
		kind: "message",
		reason: "not_started",
		issue: link,
		text: (locale) =>
			notStartedMessage(
				{
					repo: link.repo,
					issue: link.issueNumber,
					workflow: run.workflow,
					minutes: Math.floor((now - labeledAt) / 60_000),
				},
				locale,
			),
	};
}

async function isIssueStopped(
	run: RunRecord,
	deps: ReconcileDeps,
): Promise<boolean> {
	try {
		const state = await deps.github.getIssue({
			repo: run.repo,
			issue: run.issueNumber,
		});
		return state.state === "closed";
	} catch (error) {
		if (isNotFound(error)) {
			return true;
		}
		throw error;
	}
}

async function reconcileManual(
	manual: IssueThreadLink,
	deps: ReconcileDeps,
): Promise<ReconcileNotice | null> {
	const { repo, issueNumber, parentIssueNumber } = manual;
	let closeReason: "completed" | "not_planned";
	try {
		const state = await deps.github.getIssue({ repo, issue: issueNumber });
		if (state.state === "open") {
			return null;
		}
		closeReason =
			state.closeReason === "not_planned" ? "not_planned" : "completed";
		const parent = await deps.github.getIssue({
			repo,
			issue: parentIssueNumber,
		});
		if (parent.state === "closed") {
			await deps.manuals.settle({ repo, issueNumber });
			return null;
		}
	} catch (error) {
		if (!isNotFound(error)) {
			throw error;
		}
		console.warn(
			`reconcile: manual issue ${repo}#${issueNumber} or its parent #${parentIssueNumber} is not on GitHub; no longer checked`,
		);
		await deps.manuals.settle({ repo, issueNumber });
		return null;
	}
	// Left unsettled, so that it is checked again; the thread closes the parent when the last child closes.
	if (await hasOpenChild(manual, deps)) {
		return null;
	}
	await deps.github.closeIssue({
		repo,
		issue: parentIssueNumber,
		reason: closeReason,
	});
	await deps.manuals.settle({ repo, issueNumber });
	return {
		kind: "message",
		reason: "parent_closed",
		issue: manual,
		text: (locale) =>
			parentClosedMessage(repo, issueNumber, parentIssueNumber, locale),
	};
}

async function hasOpenChild(
	manual: IssueThreadLink,
	deps: ReconcileDeps,
): Promise<boolean> {
	const linked = await deps.links.children({
		repo: manual.repo,
		parentIssueNumber: manual.parentIssueNumber,
	});
	for (const child of linked) {
		if (child.kind !== "child") {
			continue;
		}
		const state = await deps.github.getIssue({
			repo: manual.repo,
			issue: child.issueNumber,
		});
		if (state.state === "open") {
			return true;
		}
	}
	return false;
}

function isNotFound(error: unknown): boolean {
	return error instanceof GitHubError && error.status === 404;
}

function byThread(notices: readonly ReconcileNotice[]): ThreadNotices[] {
	const threads = new Map<string, ReconcileNotice[]>();
	for (const notice of notices) {
		const threadId = notice.issue.threadId;
		const list = threads.get(threadId);
		if (list === undefined) {
			threads.set(threadId, [notice]);
		} else {
			list.push(notice);
		}
	}
	return [...threads].map(([threadId, list]) => ({
		threadId,
		notices: list,
	}));
}
