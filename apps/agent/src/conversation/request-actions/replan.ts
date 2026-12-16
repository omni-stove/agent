import { WORKER_MODES } from "../../decisions/ci-gate";
import {
	languageInstruction,
	PLANNING_LABEL,
	withoutPlannerPlan,
} from "../../github/parent-issue";
import type { Locale } from "../../i18n/locale";
import type { ThreadStore } from "../../questions/store";
import type {
	GitHubOperations,
	IssueState,
	IssueUnlinker,
	RepoName,
	RequestEventLog,
	RequestRecord,
	SubIssue,
} from "../../types";
import { ToolError } from "../errors";
import { type RequestWords, requestWords } from "../tools/request-messages";
import { Steps } from "../tools/steps";
import { accepted, type Checked, refused } from "./checked";

/** What {@link checkReplan} and {@link replan} need of the thread and GitHub. */
export interface ReplanDeps {
	store: ThreadStore;
	github: GitHubOperations;
	/** Forgets the withdrawn manual issues (D1's `issue_links`). */
	links: IssueUnlinker;
	/** Where the `replanned` event is recorded. */
	events: RequestEventLog;
}

/** The status a request can be planned again from. */
export type ReplannableStatus = "planning" | "waiting" | "filed";

/** The thread's request to plan again, when it can be. */
export interface ReplanTarget {
	request: RequestRecord & { status: ReplannableStatus; issueNumber: number };
}

/** What {@link replan} did. */
export interface ReplanResult {
	issueUrl: string;
	/** The comment on the parent issue that hands the note to the planner. */
	commentUrl: string;
	/** The status the request was in, which it left for `planning`. */
	previousStatus: ReplannableStatus;
	/**
	 * The manual issues detached from the parent issue (only after filing), as `#12`; those still open were closed
	 * as not planned.
	 */
	withdrawnIssues: string[];
}

/** The label the planner puts on the issues it leaves to the user. */
const MANUAL_LABEL = "manual";

/**
 * Tells, without writing anything, whether the thread's request whose parent issue is `parentIssueNumber` (the
 * thread's latest request when it is omitted) can be planned again now (see {@link replan}): there is one that is
 * not cancelled and has a parent issue, and, once filed, its parent is open, carries no issue-worker label and has
 * only manual sub-issues.
 *
 * @returns The request, or the reason it is refused in `locale`.
 * @throws The `GitHubError` of reading a filed request's parent issue and its sub-issues, as is.
 * @feature change_request
 */
export async function checkReplan(
	deps: Pick<ReplanDeps, "store" | "github">,
	locale: Locale,
	parentIssueNumber?: number,
): Promise<Checked<ReplanTarget>> {
	const target = replanTarget(deps.store, locale, parentIssueNumber);
	if (!target.ok || target.request.status !== "filed") {
		return target;
	}
	const { repo, issueNumber } = target.request;
	const parent = await deps.github.getIssue({ repo, issue: issueNumber });
	const children = await deps.github.listSubIssues({
		repo,
		issue: issueNumber,
	});
	const refusal = filedRefusal(requestWords(locale), parent, children, repo);
	return refusal === null ? target : refused(refusal);
}

/**
 * Starts the planner over on the parent issue of one of the thread's requests, with `note` (why, and what to
 * change) as a comment it reads.
 *
 * - `planning` (also after the planner failed) and `waiting`: the note is posted and `planning` is put on the
 *   parent issue again; a request waiting for answers goes back to `planning`.
 * - `filed`: only when {@link checkReplan} accepts it. The manual issues are unlinked from the thread (so that
 *   the reconciliation does not close the parent after them), closed as not planned if open, and detached from
 *   the parent; the planner's plan is cut from the parent's body, the note is posted with the instruction to plan
 *   from scratch, `planning` is put on again and the request goes back to `planning`.
 *
 * A `waiting` or `filed` request is moved to `planning` before GitHub is called, so that two calls do not both
 * re-plan it and a new request cannot be opened meanwhile; a filed request is checked again after that, and on a
 * refusal or a failed step it is moved back, and a failure names the steps done. Calling it again then picks up
 * where it stopped (the note is posted again).
 *
 * A re-plan that went through records a `replanned` event for the request, with the status it left and the
 * number of withdrawn manual issues as `detail`. In an English thread the comment also asks the planner to write
 * what the user reads in English (`languageInstruction`).
 *
 * @param input `note` is the trimmed, non-empty note; `login` the GitHub login of who asked; `threadId` the
 *   thread the event is recorded under; `locale` the thread's language; `issueNumber` the parent issue of the
 *   thread's request to plan again, omitted for the thread's latest request.
 * @throws {ToolError} When it is refused or a step fails, with the reason in `locale`.
 * @feature change_request
 */
export async function replan(
	deps: ReplanDeps,
	input: {
		note: string;
		login: string;
		threadId: string;
		locale: Locale;
		issueNumber?: number;
	},
): Promise<ReplanResult> {
	const { request } = accepted(
		replanTarget(deps.store, input.locale, input.issueNumber),
	);
	const target: Target = {
		request,
		repo: request.repo,
		issue: request.issueNumber,
		url: issueUrl(request.repo, request.issueNumber),
		note: input.note,
		login: input.login,
		locale: input.locale,
	};
	const result =
		request.status === "filed"
			? await replanFiled(deps, target)
			: await replanUnfiled(deps, target, request.status);
	await deps.events.record({
		threadId: input.threadId,
		repo: request.repo,
		issueNumber: request.issueNumber,
		kind: "replanned",
		detail: {
			from: result.previousStatus,
			withdrawn: result.withdrawnIssues.length,
		},
	});
	return result;
}

function replanTarget(
	store: ThreadStore,
	locale: Locale,
	parentNumber: number | undefined,
): Checked<ReplanTarget> {
	const words = requestWords(locale);
	const request =
		parentNumber === undefined
			? store.latestRequest()
			: store.requestForIssueNumber(parentNumber);
	if (request === null || request.status === "cancelled") {
		return refused(words.nothingToReplan);
	}
	const status = request.status;
	const issueNumber = request.issueNumber;
	if (issueNumber === null) {
		return refused(words.parentBeingCreated);
	}
	return { ok: true, request: { ...request, status, issueNumber } };
}

interface Target {
	request: RequestRecord;
	repo: RepoName;
	issue: number;
	url: string;
	note: string;
	/** The GitHub login of who asked for it. */
	login: string;
	/** The thread's language. */
	locale: Locale;
}

async function replanUnfiled(
	deps: ReplanDeps,
	target: Target,
	status: "planning" | "waiting",
): Promise<ReplanResult> {
	const { request } = target;
	const words = requestWords(target.locale);
	if (
		status === "waiting" &&
		!deps.store.transition(request.id, "waiting", "planning")
	) {
		throw new ToolError(words.changedMeanwhile, { final: true });
	}
	const steps = new Steps(target.locale);
	try {
		const comment = await postAndRestart(deps.github, steps, target, false);
		return {
			issueUrl: target.url,
			commentUrl: comment.url,
			previousStatus: status,
			withdrawnIssues: [],
		};
	} catch (error) {
		if (status === "waiting") {
			deps.store.transition(request.id, "planning", "waiting");
		}
		throw steps.failed(
			error,
			words.replanStopped(target.url),
			status === "waiting"
				? words.replanStillWaiting
				: words.replanStillPlanning,
		);
	}
}

async function replanFiled(
	deps: ReplanDeps,
	target: Target,
): Promise<ReplanResult> {
	const { request, repo, issue } = target;
	const words = requestWords(target.locale);
	if (!deps.store.transition(request.id, "filed", "planning")) {
		throw new ToolError(words.changedMeanwhile, { final: true });
	}
	const steps = new Steps(target.locale);
	const restore = () => deps.store.transition(request.id, "planning", "filed");
	let parent: IssueState;
	let children: SubIssue[];
	try {
		parent = await deps.github.getIssue({ repo, issue });
		children = await deps.github.listSubIssues({ repo, issue });
	} catch (error) {
		restore();
		throw steps.failed(
			error,
			words.replanParentUnread(target.url),
			words.stillFiled,
		);
	}
	const refusal = filedRefusal(words, parent, children, repo);
	if (refusal !== null) {
		restore();
		throw new ToolError(refusal, { final: true });
	}
	const detached: string[] = [];
	try {
		for (const child of children) {
			const name = issueName(child.repo, child.number, repo);
			await deps.links.unlink({
				repo: child.repo,
				parentIssueNumber: issue,
				issueNumber: child.number,
			});
			if (child.state === "open") {
				await steps.run(words.closedManual(name), () =>
					deps.github.closeIssue({
						repo: child.repo,
						issue: child.number,
						reason: "not_planned",
					}),
				);
			}
			await steps.run(words.detachedSubIssue(name), () =>
				deps.github.removeSubIssue({ repo, issue, subIssue: child }),
			);
			detached.push(name);
		}
		const body = withoutPlannerPlan(parent.body);
		if (body !== parent.body) {
			await steps.run(words.removedPlan, () =>
				deps.github.updateIssueBody({ repo, issue, body }),
			);
		}
		const comment = await postAndRestart(deps.github, steps, target, true);
		return {
			issueUrl: target.url,
			commentUrl: comment.url,
			previousStatus: "filed",
			withdrawnIssues: detached,
		};
	} catch (error) {
		restore();
		throw steps.failed(
			error,
			words.replanStopped(target.url),
			words.stillFiledResume,
		);
	}
}

/**
 * Returns why a filed request cannot be planned again, in `words`' language, or `null` if it can: the parent is
 * closed, carries an issue-worker label, or has a sub-issue that is not manual. Work on those may be under way,
 * which the agent does not undo.
 */
function filedRefusal(
	words: RequestWords,
	parent: IssueState,
	children: readonly SubIssue[],
	repo: RepoName,
): string | null {
	if (parent.state === "closed") {
		return words.replanParentClosed(parent.url);
	}
	const workerLabels = parent.labels.filter((label) =>
		WORKER_MODES.some((mode) => sameName(mode, label)),
	);
	if (workerLabels.length > 0) {
		return words.replanWorkerLabels(workerLabels);
	}
	const others = children.filter(
		(child) => !child.labels.some((label) => sameName(label, MANUAL_LABEL)),
	);
	if (others.length > 0) {
		return words.replanNonManualChildren(
			others.map((child) => issueName(child.repo, child.number, repo)),
		);
	}
	return null;
}

async function postAndRestart(
	github: GitHubOperations,
	steps: Steps,
	target: Target,
	fromScratch: boolean,
): Promise<{ url: string }> {
	const { repo, issue } = target;
	const words = requestWords(target.locale);
	const comment = await steps.run(words.commentedOnParent, () =>
		github.commentOnIssue({
			repo,
			issue,
			body: replanComment({
				note: target.note,
				requestedBy: target.login,
				fromScratch,
				locale: target.locale,
			}),
		}),
	);
	// The planner starts on the `labeled` event, so the label is put on again even when it is still there.
	await steps.run(words.removedLabel(PLANNING_LABEL), () =>
		github.removeLabel({ repo, issue, label: PLANNING_LABEL }),
	);
	await steps.run(words.putLabelBack(PLANNING_LABEL), () =>
		github.addLabels({ repo, issue, labels: [PLANNING_LABEL] }),
	);
	return comment;
}

/** The heading of the comment {@link replanComment} builds. */
export const REPLAN_HEADING = "## 計画のやり直し";

/**
 * Builds the comment that asks the planner to plan a parent issue again.
 *
 * @param input `note` is the reason and what to change, quoted as written; `requestedBy` the GitHub login of
 *   who asked, written without `@` so that they are not notified; `fromScratch` adds that the filed plan was
 *   withdrawn and must not be reused; `locale` the thread's language, which adds `languageInstruction` for
 *   English.
 */
export function replanComment(input: {
	note: string;
	requestedBy: string;
	fromScratch: boolean;
	locale: Locale;
}): string {
	const lines = [
		REPLAN_HEADING,
		"",
		"次の内容を踏まえて計画し直してください。",
	];
	if (input.fromScratch) {
		lines.push(
			"起票済みの計画（manual の Issue と、本文に書かれていた計画）は取り消しました。前回の計画は使わず、最初から調べ直してください。",
		);
	}
	lines.push(...languageInstruction(input.locale));
	lines.push(
		"",
		input.note
			.trim()
			.split("\n")
			.map((line) => (line === "" ? ">" : `> ${line}`))
			.join("\n"),
		"",
		`- 求めた人: ${input.requestedBy}`,
		"",
	);
	return lines.join("\n");
}

// GitHub treats label and repo names case-insensitively.
function sameName(a: string, b: string): boolean {
	return a.toLowerCase() === b.toLowerCase();
}

function issueName(repo: RepoName, number: number, home: RepoName): string {
	return sameName(repo, home) ? `#${number}` : `${repo}#${number}`;
}

function issueUrl(repo: RepoName, number: number): string {
	return `https://github.com/${repo}/issues/${number}`;
}
