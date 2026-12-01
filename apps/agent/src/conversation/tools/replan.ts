import { WORKER_MODES } from "../../decisions/ci-gate";
import { PLANNING_LABEL, withoutPlannerPlan } from "../../github/parent-issue";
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
	previous_status: "planning" | "waiting" | "filed";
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
 * - `filed`: only when every sub-issue of the parent is labelled `manual` and the parent has no issue-worker
 *   label, and the parent is open. The manual issues are unlinked from the thread (so that the reconciliation
 *   does not close the parent after them), closed as not planned if open, and detached from the parent; the
 *   planner's plan is cut from the
 *   parent's body, the note is posted with the instruction to plan from scratch, `planning` is put on again and
 *   the request goes back to `planning`. Otherwise it is refused before anything is written, telling the user
 *   to make the request again in a new thread.
 *
 * A `waiting` or `filed` request is moved to `planning` before GitHub is called, so that two calls do not both
 * re-plan it and a new request cannot be opened meanwhile; on a refusal or a failed step it is moved back, and a
 * failure names the steps done. Calling the tool again then picks up where it stopped (the note is posted again).
 *
 * A re-plan that went through records a `replanned` event for the request, with the status it left and the number
 * of withdrawn manual issues as `detail`.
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
			"Start the planner over on the parent issue of this thread's request. Call it when the user says the plan",
			"is wrong, asks to retry after the planner failed, adds to the request while it is being planned, or",
			"corrects an answer the planner already received (one no longer in open_questions). note is all the planner gets from the thread, so write it as a",
			"self-contained statement, in the user's language, of why the plan is redone and what to change.",
			"It works while the request is being planned or waits for answers; once issues are filed, only when all",
			"of them are manual, and they are then closed. Otherwise it is refused: tell the user to make the request",
			"again in a new thread. After it succeeds, post `reply` as it is.",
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
			const note = typeof input.note === "string" ? input.note.trim() : "";
			if (note === "") {
				throw new ToolError("計画をやり直す理由が空です");
			}
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const request = deps.store.latestRequest();
			if (request === null || request.status === "cancelled") {
				throw new ToolError(
					"このスレッドには計画し直せる依頼がありません。新しく依頼してください",
				);
			}
			if (request.issueNumber === null) {
				throw new ToolError(
					"親 Issue を作っている途中です。少し待ってからやり直してください",
				);
			}
			const target: Target = {
				request,
				repo: request.repo,
				issue: request.issueNumber,
				url: issueUrl(request.repo, request.issueNumber),
				note,
				login: actor.user.githubLogin,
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
}

type Deps = Parameters<typeof replanTool>[0];

async function replanUnfiled(
	deps: Deps,
	target: Target,
	status: "planning" | "waiting",
): Promise<ReplanOutput> {
	const { request } = target;
	if (
		status === "waiting" &&
		!deps.store.transition(request.id, "waiting", "planning")
	) {
		throw changedMeanwhile();
	}
	const steps = new Steps();
	try {
		const comment = await postAndRestart(deps.github, steps, target, false);
		return {
			reply: `計画し直しています: ${target.url}`,
			issue_url: target.url,
			comment_url: comment.url,
			previous_status: status,
			withdrawn_issues: [],
		};
	} catch (error) {
		if (status === "waiting") {
			deps.store.transition(request.id, "planning", "waiting");
		}
		throw steps.failed(
			error,
			`親 Issue ${target.url} の計画のやり直しは途中で止まりました`,
			status === "waiting"
				? "依頼は回答待ちのままです。もう一度やり直しを頼んでください"
				: "依頼は計画中のままです。もう一度やり直しを頼んでください",
		);
	}
}

async function replanFiled(deps: Deps, target: Target): Promise<ReplanOutput> {
	const { request, repo, issue } = target;
	if (!deps.store.transition(request.id, "filed", "planning")) {
		throw changedMeanwhile();
	}
	const steps = new Steps();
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
			`親 Issue ${target.url} の状態を読めなかったため、計画をやり直していません`,
			"依頼は起票済みのままです",
		);
	}
	const refusal = filedRefusal(parent, children, repo);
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
				await steps.run(`manual の ${name} を閉じた`, () =>
					deps.github.closeIssue({
						repo: child.repo,
						issue: child.number,
						reason: "not_planned",
					}),
				);
			}
			await steps.run(`${name} を sub-issue から外した`, () =>
				deps.github.removeSubIssue({ repo, issue, subIssue: child }),
			);
			detached.push(name);
		}
		const body = withoutPlannerPlan(parent.body);
		if (body !== parent.body) {
			await steps.run("親 Issue の本文から計画の節を消した", () =>
				deps.github.updateIssueBody({ repo, issue, body }),
			);
		}
		const comment = await postAndRestart(deps.github, steps, target, true);
		return {
			reply:
				detached.length === 0
					? `計画し直しています: ${target.url}`
					: `計画し直しています: ${target.url}\n取り下げた manual の Issue: ${detached.join("、")}`,
			issue_url: target.url,
			comment_url: comment.url,
			previous_status: "filed",
			withdrawn_issues: detached,
		};
	} catch (error) {
		restore();
		throw steps.failed(
			error,
			`親 Issue ${target.url} の計画のやり直しは途中で止まりました`,
			"依頼は起票済みのままです。もう一度やり直しを頼むと、残りの操作から続けます",
		);
	}
}

/**
 * Returns why a filed request cannot be planned again, or `null` if it can: the parent is closed, carries an
 * issue-worker label, or has a sub-issue that is not manual. Work on those may be under way, which the agent
 * does not undo.
 */
function filedRefusal(
	parent: IssueState,
	children: readonly SubIssue[],
	repo: RepoName,
): string | null {
	const next =
		"この依頼の計画はやり直せません。やり直したい内容は、新しいスレッドで依頼し直してください";
	if (parent.state === "closed") {
		return `親 Issue ${parent.url} は閉じています。${next}`;
	}
	const workerLabels = parent.labels.filter((label) =>
		WORKER_MODES.some((mode) => sameName(mode, label)),
	);
	if (workerLabels.length > 0) {
		return `親 Issue に issue-worker のラベル（${workerLabels.join("、")}）が付いていて、作業が始まっている可能性があります。${next}`;
	}
	const others = children.filter(
		(child) => !child.labels.some((label) => sameName(label, MANUAL_LABEL)),
	);
	if (others.length > 0) {
		const names = others.map((child) =>
			issueName(child.repo, child.number, repo),
		);
		return `起票済みの子 Issue に manual 以外のもの（${names.join("、")}）があり、作業が始まっている可能性があります。${next}`;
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
	const comment = await steps.run("親 Issue にコメントした", () =>
		github.commentOnIssue({
			repo,
			issue,
			body: replanComment({
				note: target.note,
				requestedBy: target.login,
				fromScratch,
			}),
		}),
	);
	// The planner starts on the `labeled` event, so the label is put on again even when it is still there.
	await steps.run(`${PLANNING_LABEL} を外した`, () =>
		github.removeLabel({ repo, issue, label: PLANNING_LABEL }),
	);
	await steps.run(`${PLANNING_LABEL} を付け直した`, () =>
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
 *   withdrawn and must not be reused.
 */
export function replanComment(input: {
	note: string;
	requestedBy: string;
	fromScratch: boolean;
}): string {
	const lines = [
		REPLAN_HEADING,
		"",
		"スレッドで計画のやり直しを求められました。次の内容を踏まえて計画し直してください。",
	];
	if (input.fromScratch) {
		lines.push(
			"起票済みの計画（manual の Issue と、本文に書かれていた計画）は取り消しました。前回の計画は使わず、最初から調べ直してください。",
		);
	}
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

function changedMeanwhile(): ToolError {
	return new ToolError(
		"依頼の状態が変わったところでした。スレッドの状態を確かめて、もう一度お願いします",
	);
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
