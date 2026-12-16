import { WORKER_MODES } from "../../decisions/ci-gate";
import type { Locale } from "../../i18n/locale";
import type {
	GitHubOperations,
	IssueRunLookup,
	IssueState,
	IssueThreadLink,
	IssueThreadLookup,
	RepoName,
} from "../../types";
import { requestWords } from "../tools/request-messages";
import { issueName } from "../tools/request-tree";
import { accepted, type Checked, refused } from "./checked";

/** What {@link checkAmend} and {@link amendIssue} need. */
export interface AmendDeps {
	github: GitHubOperations;
	/** Finds the issue's request (D1's `issue_links`). */
	links: Pick<IssueThreadLookup, "find">;
	/** The run ledger (D1's `runs`). */
	runs: IssueRunLookup;
	/** The channel's repo, the only one whose issues can be corrected; `null` for an unbound channel. */
	repo: RepoName | null;
}

/** The issue to correct, as the user names it. */
export interface AmendTarget {
	/** `owner/name` of the issue's repo; `null` or blank for the channel's repo. */
	repo: string | null;
	issueNumber: number;
	/** The thread's language, which a refusal is written in. */
	locale: Locale;
}

/** The issue {@link checkAmend} accepted. */
export interface AmendableIssue {
	link: IssueThreadLink;
	issue: IssueState;
	/** `owner/name#number`. */
	name: string;
}

/** What {@link amendIssue} did. */
export interface AmendResult {
	name: string;
	issueUrl: string;
	/** Whether the issue worker was started on it before, so the user may want it run again. */
	ranBefore: boolean;
}

/** The heading of the section {@link amendIssue} appends to an issue's body. */
export const AMEND_HEADING = "## 訂正";

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Tells, without writing anything, whether a correction can be appended to the issue now (see
 * {@link amendIssue}). It is refused when the repo is unknown or not a repo name, the number is not an issue
 * number, the channel has no repo or the issue is of another repo than the channel's, or the issue is a parent
 * issue (planned again instead), was not filed by the agent, is closed, has a
 * planner or issue-worker run in flight, or has an open pull request that will close it (the worker already did the
 * work; the PR is changed instead).
 *
 * @returns The issue and the request link, or the reason it is refused in `target.locale`.
 * @throws The `GitHubError` of reading the issue or its pull requests, as is.
 * @feature change_request
 */
export async function checkAmend(
	deps: AmendDeps,
	target: AmendTarget,
): Promise<Checked<AmendableIssue>> {
	const words = requestWords(target.locale);
	const repo = target.repo?.trim() || deps.repo;
	if (repo === null) {
		return refused(words.unknownRepo);
	}
	if (!REPO_PATTERN.test(repo)) {
		return refused(words.notRepoName(repo));
	}
	const { issueNumber } = target;
	if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) {
		return refused(words.unknownIssueNumber);
	}
	// The issue worker implements what is appended, so a channel may only change its own repo's issues.
	if (deps.repo === null) {
		return refused(words.amendWithoutChannelRepo(`${repo}#${issueNumber}`));
	}
	if (!sameName(repo, deps.repo)) {
		return refused(words.amendOtherRepo(`${repo}#${issueNumber}`, deps.repo));
	}
	const link = await deps.links.find({ repo, issueNumber });
	if (link === null) {
		return refused(words.notFiledByAgent(`${repo}#${issueNumber}`));
	}
	const name = `${link.repo}#${link.issueNumber}`;
	if (link.kind === "parent") {
		return refused(words.amendParent(name));
	}
	const ref = { repo: link.repo, issue: link.issueNumber };
	const [issue, runs, pulls] = await Promise.all([
		deps.github.getIssue(ref),
		deps.runs.activeOn({ repo: link.repo, issueNumber: link.issueNumber }),
		deps.github.listOpenPullRequestsClosing(ref),
	]);
	if (issue.state === "closed") {
		return refused(words.amendClosed(name));
	}
	const run = runs[0];
	if (run !== undefined) {
		return refused(words.amendRunActive(name, run.workflow));
	}
	if (pulls.length > 0) {
		return refused(
			words.amendPullsOpen(
				name,
				pulls.map((pull) => issueName(link.repo, pull)),
			),
		);
	}
	return { ok: true, link, issue, name };
}

/**
 * Appends `correction` to the body of a child or manual issue the agent filed for any thread's request, as a
 * {@link AMEND_HEADING} section, so that whoever works on it next (the user for a manual issue, the issue worker
 * for a child) reads it. It is appended rather than written into the body, because the model never sees the body
 * and cannot rewrite it. The issue may belong to another thread's request.
 *
 * @param input `correction` is the trimmed, non-empty correction; `login` the GitHub login of who asked.
 * @throws {ToolError} When {@link checkAmend} refuses, with its reason.
 * @feature change_request
 */
export async function amendIssue(
	deps: AmendDeps,
	input: AmendTarget & { correction: string; login: string },
): Promise<AmendResult> {
	const { link, issue, name } = accepted(await checkAmend(deps, input));
	await deps.github.updateIssueBody({
		repo: link.repo,
		issue: link.issueNumber,
		body: amendedBody(issue.body, input.correction, input.login),
	});
	return {
		name,
		issueUrl: issue.url,
		ranBefore: issue.labels.some((label) =>
			WORKER_MODES.some((mode) => sameName(mode, label)),
		),
	};
}

/**
 * Appends a correction section to an issue's body.
 *
 * @param login The GitHub login of who asked, written without `@` so that asking does not notify them.
 */
export function amendedBody(
	body: string,
	correction: string,
	login: string,
): string {
	const section = [
		AMEND_HEADING,
		"",
		"次の訂正が上の内容と食い違うところは、訂正を優先してください。",
		"",
		correction.trim(),
		"",
		`- 依頼者: ${login}`,
		"",
	].join("\n");
	const trimmed = body.trimEnd();
	return trimmed === "" ? section : `${trimmed}\n\n${section}`;
}

// GitHub treats label and repo names case-insensitively.
function sameName(a: string, b: string): boolean {
	return a.toLowerCase() === b.toLowerCase();
}
