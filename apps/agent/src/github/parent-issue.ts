import type { GitHubOperations, IssueRef, RepoName } from "../types";

/** The label that starts the planner on a parent issue. */
export const PLANNING_LABEL = "planning";

/**
 * Files a request as a parent issue labelled {@link PLANNING_LABEL}, which starts the planner on it.
 *
 * The planner reads the issue body as the request, so the body is the request's text as the user wrote it,
 * followed by a link back to the thread.
 *
 * @param input `title` is the issue title; `request` the request's text; `threadUrl` the permalink of the
 *   chat thread it came from; `related` the URLs of other requests' issues it overlaps or follows, listed under
 *   the request for the planner. With `startPlanner: false` the issue is created without the label, so that
 *   materials can be registered on it before the planner reads them; then call {@link startPlanner}.
 * @returns The created issue; store its number on the thread's request.
 * @throws {GitHubError} With a reason that can be posted to the thread.
 */
export function openParentIssue(
	github: GitHubOperations,
	input: {
		repo: RepoName;
		title: string;
		request: string;
		threadUrl: string;
		related?: readonly string[];
		startPlanner?: boolean;
	},
): Promise<IssueRef> {
	return github.createIssue({
		repo: input.repo,
		title: input.title,
		body: parentIssueBody(input.request, input.threadUrl, input.related),
		labels: input.startPlanner === false ? [] : [PLANNING_LABEL],
	});
}

/**
 * Starts the planner on a parent issue opened with `startPlanner: false`, by adding {@link PLANNING_LABEL}.
 *
 * @throws {GitHubError} With a reason that can be posted to the thread.
 */
export function startPlanner(
	github: GitHubOperations,
	issue: { repo: RepoName; issue: number },
): Promise<void> {
	return github.addLabels({ ...issue, labels: [PLANNING_LABEL] });
}

/**
 * Returns the body {@link openParentIssue} gives a parent issue: the request, the related issues under
 * 「関連する依頼」 when there are any, and the thread's link.
 */
export function parentIssueBody(
	request: string,
	threadUrl: string,
	related: readonly string[] = [],
): string {
	const links =
		related.length === 0
			? ""
			: `\n\n関連する依頼:\n${related.map((url) => `- ${url}`).join("\n")}`;
	return `${request.trim()}${links}\n\n---\n\n依頼のスレッド: ${threadUrl}\n`;
}

/** The line the planner writes into a parent issue's body, above the plan it appends. */
export const PLANNER_PLAN_MARKER = "<!-- planner-plan -->";

/**
 * Returns the request part of a parent issue's body: everything above the first {@link PLANNER_PLAN_MARKER},
 * with the whitespace before the marker reduced to one trailing newline (as {@link parentIssueBody} ends), or
 * `""` if nothing is above it. A body without the marker is returned as is.
 *
 * Use it to rewrite the body without the planner's plan, e.g. before the planner writes a new one.
 */
export function withoutPlannerPlan(body: string): string {
	const marker = body.indexOf(PLANNER_PLAN_MARKER);
	if (marker === -1) {
		return body;
	}
	const request = body.slice(0, marker).trimEnd();
	return request === "" ? "" : `${request}\n`;
}

/**
 * Posts `comment` (the answers, or a follow-up request) on the parent issue and starts the planner again.
 *
 * The planner starts on the `labeled` event, so {@link PLANNING_LABEL} is removed and added back even when it
 * is still on the issue. The comment goes first because the planner reads the issue's comments as its input.
 *
 * @returns The comment's URL.
 * @throws {GitHubError} With a reason that can be posted to the thread. If it is thrown after the comment was
 *   posted, the comment stays and the issue may be left without the label.
 */
export async function replan(
	github: GitHubOperations,
	input: { repo: RepoName; issue: number; comment: string },
): Promise<{ url: string }> {
	const comment = await github.commentOnIssue({
		repo: input.repo,
		issue: input.issue,
		body: input.comment,
	});
	await github.removeLabel({
		repo: input.repo,
		issue: input.issue,
		label: PLANNING_LABEL,
	});
	await github.addLabels({
		repo: input.repo,
		issue: input.issue,
		labels: [PLANNING_LABEL],
	});
	return comment;
}
