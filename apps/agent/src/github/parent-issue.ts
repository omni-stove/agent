import type { Locale } from "../i18n/locale";
import type { GitHubOperations, IssueRef, RepoName } from "../types";

/** The label that starts the planner on a parent issue. */
export const PLANNING_LABEL = "planning";

/**
 * The label of a parent issue filed from a proposer's proposal (omni-stove/.github's `install.sh --proposer`
 * creates it), by which the proposer finds the proposals made before.
 */
export const PROPOSAL_LABEL = "proposal";

/**
 * Files a request as a parent issue labelled {@link PLANNING_LABEL}, which starts the planner on it.
 *
 * The planner reads the issue body as the request, so the body is the proposal the thread decided (see
 * `REQUEST_DESCRIPTION` in request-open.ts), followed by a link back to the thread for people and for
 * `findRelatedRequests`, and for an English thread by {@link ENGLISH_THREAD_INSTRUCTION}.
 *
 * @param input `title` is the issue title; `request` the decided proposal; `threadUrl` the permalink of the
 *   chat thread it came from; `related` the URLs of other requests' issues it overlaps or follows, listed under
 *   the request for the planner; `locale` the thread's language. With `startPlanner: false` the issue is created
 *   without the label, so that materials can be registered on it before the planner reads them (or, for a proposal,
 *   until someone adopts it); then call {@link startPlanner}. `labels` are added besides, such as
 *   {@link PROPOSAL_LABEL}.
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
		labels?: readonly string[];
		locale: Locale;
	},
): Promise<IssueRef> {
	return github.createIssue({
		repo: input.repo,
		title: input.title,
		body: localizedParentIssueBody(input),
		labels: [
			...(input.startPlanner === false ? [] : [PLANNING_LABEL]),
			...(input.labels ?? []),
		],
	});
}

/**
 * Returns the whole body {@link openParentIssue} gives a parent issue: {@link parentIssueBody}, followed for an
 * English thread by {@link ENGLISH_THREAD_INSTRUCTION}. Use it to rewrite the body of an issue opened before its
 * thread existed, once the thread's link is known.
 */
export function localizedParentIssueBody(input: {
	request: string;
	threadUrl: string;
	related?: readonly string[];
	locale: Locale;
}): string {
	return withLanguageInstruction(
		parentIssueBody(input.request, input.threadUrl, input.related),
		input.locale,
	);
}

/** The label that starts the issue worker on a follow-up opened by {@link openFollowUpIssue}. */
export const FOLLOW_UP_LABEL = "implementation";

/**
 * Files a follow-up of earlier requests as a parent issue labelled {@link FOLLOW_UP_LABEL}, which starts the
 * issue worker on it with no planner and no children: a request with no sub-issues whose parent carries a
 * worker label is what the planner files when it does not split, so the rest of the agent treats it the same.
 *
 * @param input As {@link openParentIssue}; `followed` the URLs of the requests it builds on, listed under the
 *   request with a line telling the worker to build on their plan and work. For an English thread the body ends
 *   with {@link ENGLISH_THREAD_INSTRUCTION}.
 * @returns The created issue; store its number on the thread's request.
 * @throws {GitHubError} With a reason that can be posted to the thread.
 */
export function openFollowUpIssue(
	github: GitHubOperations,
	input: {
		repo: RepoName;
		title: string;
		request: string;
		threadUrl: string;
		followed: readonly string[];
		locale: Locale;
	},
): Promise<IssueRef> {
	return github.createIssue({
		repo: input.repo,
		title: input.title,
		body: withLanguageInstruction(
			parentIssueBody(
				input.request,
				input.threadUrl,
				input.followed,
				FOLLOW_UP_HEADING,
			),
			input.locale,
		),
		labels: [FOLLOW_UP_LABEL],
	});
}

/**
 * The line put into a parent issue, and into a comment that plans it again, for a request made in English: the
 * planner and the issue worker write everything else on GitHub in Japanese.
 */
export const ENGLISH_THREAD_INSTRUCTION =
	"依頼者は英語で話しているので、利用者に見せる質問・選択肢・計画と、worker が求める判断は英語で書いてください。";

/**
 * Returns the lines to add to what the planner reads for a thread in `locale`: {@link ENGLISH_THREAD_INSTRUCTION}
 * for English, none for Japanese.
 */
export function languageInstruction(locale: Locale): string[] {
	return locale === "en" ? [ENGLISH_THREAD_INSTRUCTION] : [];
}

// Put after the thread's link, so that `findRelatedRequests` does not take it for part of the request.
function withLanguageInstruction(body: string, locale: Locale): string {
	const lines = languageInstruction(locale);
	return lines.length === 0 ? body : `${body}\n${lines.join("\n")}\n`;
}

/** The heading {@link openFollowUpIssue} puts over the requests a follow-up builds on. */
export const FOLLOW_UP_HEADING =
	"続きの依頼です。planner を通していないので、次の依頼の計画と実装を前提に、足りないところだけを作ってください:";

const RELATED_HEADING = "関連する依頼:";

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
 * `heading` (「関連する依頼:」 unless given) when there are any, and the thread's link.
 */
export function parentIssueBody(
	request: string,
	threadUrl: string,
	related: readonly string[] = [],
	heading: string = RELATED_HEADING,
): string {
	const links =
		related.length === 0
			? ""
			: `\n\n${heading}\n${related.map((url) => `- ${url}`).join("\n")}`;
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
 * @param input `postedUrl` is the URL of the same comment posted by an earlier call that failed afterwards; it
 *   is then not posted again, and only the label is put back on. `onPosted` is told the URL of a comment posted
 *   here before the label is touched, so that the caller can keep it for such a retry.
 * @returns The comment's URL.
 * @throws {GitHubError} With a reason that can be posted to the thread. If it is thrown after the comment was
 *   posted, the comment stays and the issue may be left without the label.
 */
export async function replan(
	github: GitHubOperations,
	input: {
		repo: RepoName;
		issue: number;
		comment: string;
		postedUrl?: string | null;
		onPosted?: (url: string) => void;
	},
): Promise<{ url: string }> {
	let comment: { url: string };
	if (input.postedUrl === undefined || input.postedUrl === null) {
		comment = await github.commentOnIssue({
			repo: input.repo,
			issue: input.issue,
			body: input.comment,
		});
		input.onPosted?.(comment.url);
	} else {
		comment = { url: input.postedUrl };
	}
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
