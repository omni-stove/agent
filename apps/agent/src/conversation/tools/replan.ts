import { WORKER_MODES } from "../../decisions/ci-gate";
import {
	languageInstruction,
	PLANNING_LABEL,
	withoutPlannerPlan,
} from "../../github/parent-issue";
import type { Locale } from "../../i18n/locale";
import type { ThreadStore } from "../../questions/store";
import type {
	ConversationTool,
	GitHubOperations,
	IssueState,
	IssueUnlinker,
	RepoName,
	RequestEventLog,
	RequestRecord,
	SubIssue,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { type RequestWords, requestWords } from "./request-messages";
import { Steps } from "./steps";

/** The input of `replan`, as the model sends it. */
export interface ReplanInput {
	/** Why the plan is redone and what to change, as a self-contained statement for the planner. */
	note: string;
}

/** What `replan` returns to the model. */
export interface ReplanOutput {
	/** The line to post to the thread: 「計画し直しています」 and the parent issue's link. */
	reply: string;
	issue_url: string;
	/** The comment on the parent issue that hands the note to the planner. */
	comment_url: string;
	/** The status the request was in, which it left for `planning`. */
	previous_status: "held" | "planning" | "waiting" | "filed";
	/**
	 * The manual issues detached from the parent issue (only after filing), as `#12`; those still open were closed
	 * as not planned.
	 */
	withdrawn_issues: string[];
}

/** The label the planner puts on the issues it leaves to the user. */
const MANUAL_LABEL = "manual";

/**
 * Builds the conversation tool `replan`, which starts the planner over on the parent issue of the thread's
 * latest request, with the user's `note` (why, and what to change) as a comment it reads.
 *
 * - `planning` (also after the planner failed) and `waiting`: the note is posted and `planning` is put on the
 *   parent issue again; a request waiting for answers goes back to `planning`.
 * - `held`: the same, the request moving to `planning`; refused while another request of the thread is being
 *   planned or waits for answers, as one request is planned at a time.
 * - `filed`: only when every sub-issue of the parent is labelled `manual` and the parent has no issue-worker
 *   label, and the parent is open. The manual issues are unlinked from the thread (so that the reconciliation
 *   does not close the parent after them), closed as not planned if open, and detached from the parent; the
 *   planner's plan is cut from the
 *   parent's body, the note is posted with the instruction to plan from scratch, `planning` is put on again and
 *   the request goes back to `planning`. Otherwise it is refused before anything is written, telling the user
 *   to make the request again in a new thread.
 *
 * A `held`, `waiting` or `filed` request is moved to `planning` before GitHub is called, so that two calls do not both
 * re-plan it and a new request cannot be opened meanwhile; on a refusal or a failed step it is moved back, and a
 * failure names the steps done. Calling the tool again then picks up where it stopped (the note is posted again).
 *
 * A re-plan that went through records a `replanned` event for the request, with the status it left and the number
 * of withdrawn manual issues as `detail`. In an English thread the comment also asks the planner to write what
 * the user reads in English (`languageInstruction`).
 *
 * @param deps `links` forgets the withdrawn manual issues (D1's `issue_links`); `events` is where the event is
 *   recorded.
 */
export function replanTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	links: IssueUnlinker;
	events: RequestEventLog;
}): ConversationTool<ReplanInput, ReplanOutput> {
	return {
		name: "replan",
		description: [
			"Start the planner over on this thread's request. When it is refused, tell the user to make the request",
			"again in a new thread.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				note: {
					type: "string",
					description:
						"Why the plan is redone and what to change, self-contained, in the user's language.",
				},
			},
			required: ["note"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = requestWords(context.locale);
			const note = typeof input.note === "string" ? input.note.trim() : "";
			if (note === "") {
				throw new ToolError(words.emptyReplanNote);
			}
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const request = deps.store.latestRequest();
			if (request === null || request.status === "cancelled") {
				throw new ToolError(words.nothingToReplan);
			}
			if (request.issueNumber === null) {
				throw new ToolError(words.parentBeingCreated);
			}
			const target: Target = {
				request,
				repo: request.repo,
				issue: request.issueNumber,
				url: issueUrl(request.repo, request.issueNumber),
				note,
				login: actor.user.githubLogin,
				locale: context.locale,
			};
			const output =
				request.status === "filed"
					? await replanFiled(deps, target)
					: await replanUnfiled(deps, target, request.status);
			await deps.events.record({
				threadId: context.threadId,
				repo: request.repo,
				issueNumber: request.issueNumber,
				kind: "replanned",
				detail: {
					from: output.previous_status,
					withdrawn: output.withdrawn_issues.length,
				},
			});
			return output;
		},
	};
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

type Deps = Parameters<typeof replanTool>[0];

async function replanUnfiled(
	deps: Deps,
	target: Target,
	status: "held" | "planning" | "waiting",
): Promise<ReplanOutput> {
	const { request } = target;
	const words = requestWords(target.locale);
	if (
		status !== "planning" &&
		!deps.store.transition(request.id, status, "planning")
	) {
		throw new ToolError(
			status === "held" &&
				deps.store.request(request.id)?.status === "held" &&
				deps.store.otherRequestPlanned(request.id)
				? words.replanOtherPlanned
				: words.changedMeanwhile,
		);
	}
	const steps = new Steps(target.locale);
	try {
		const comment = await postAndRestart(deps.github, steps, target, false);
		return {
			reply: words.replanning(target.url, []),
			issue_url: target.url,
			comment_url: comment.url,
			previous_status: status,
			withdrawn_issues: [],
		};
	} catch (error) {
		if (status !== "planning") {
			deps.store.transition(request.id, "planning", status);
		}
		throw steps.failed(
			error,
			words.replanStopped(target.url),
			{
				held: words.replanStillHeld,
				planning: words.replanStillPlanning,
				waiting: words.replanStillWaiting,
			}[status],
		);
	}
}

async function replanFiled(deps: Deps, target: Target): Promise<ReplanOutput> {
	const { request, repo, issue } = target;
	const words = requestWords(target.locale);
	if (!deps.store.transition(request.id, "filed", "planning")) {
		throw new ToolError(words.changedMeanwhile);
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
		throw new ToolError(refusal);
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
			reply: words.replanning(target.url, detached),
			issue_url: target.url,
			comment_url: comment.url,
			previous_status: "filed",
			withdrawn_issues: detached,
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
