import { pullFixRequest } from "../../decisions/github-asks";
import { GitHubError } from "../../github/errors";
import type { Locale } from "../../i18n/locale";
import { pullsWords } from "../../pulls/messages";
import type {
	GitHubOperations,
	IssueRunLookup,
	OpenPullRequest,
	RepoName,
} from "../../types";
import { ToolError } from "../errors";
import { accepted, type Checked, refused } from "./checked";

/** What {@link checkPullRequestFix} and {@link fixPullRequest} need. */
export interface FixPullRequestDeps {
	github: GitHubOperations;
	/** The run ledger (D1's `runs`). */
	runs: IssueRunLookup;
	/** The channel's repo. */
	repo: RepoName;
}

/** The pull request to change, as the user names it. */
export interface FixTarget {
	/** `owner/name` of the pull request's repo; `null` for the channel's repo. */
	repo: string | null;
	pullNumber: number;
	/** The thread's language, which a refusal is written in. */
	locale: Locale;
}

/** The pull request {@link checkPullRequestFix} accepted. */
export interface FixablePullRequest {
	pull: OpenPullRequest;
	/** `PR #12`. */
	name: string;
}

/** What {@link fixPullRequest} did. */
export interface FixResult {
	name: string;
	pullUrl: string;
}

/**
 * Tells, only reading from GitHub, whether `fix-request.yml` can be started on the pull request now (see
 * {@link fixPullRequest}). Refused: a PR of another repo than the channel's, a closed one, one
 * whose branch is in a fork, one already being fixed by `fix-request.yml`, and one whose closing issues have a
 * planner or issue-worker run in flight, which would push to the same branch.
 *
 * @returns The pull request, or the reason it is refused in `target.locale`.
 * @throws The `GitHubError` of reading the pull request and its closing issues, as is.
 * @feature change_request
 */
export async function checkPullRequestFix(
	deps: FixPullRequestDeps,
	target: FixTarget,
): Promise<Checked<FixablePullRequest>> {
	const words = pullsWords(target.locale);
	const name = `PR #${target.pullNumber}`;
	if (
		target.repo !== null &&
		target.repo.toLowerCase() !== deps.repo.toLowerCase()
	) {
		return refused(
			words.fixOtherRepo(`${target.repo}#${target.pullNumber}`, deps.repo),
		);
	}
	const ref = { repo: deps.repo, pull: target.pullNumber };
	const pull = await deps.github.getOpenPullRequest(ref);
	if (pull === null) {
		return refused(words.closed(name));
	}
	if (pull.crossRepository) {
		return refused(words.fork(name));
	}
	if (pull.fixRequested) {
		return refused(words.refixing(name));
	}
	for (const issue of await deps.github.listClosingIssues(ref)) {
		const [run] = await deps.runs.activeOn({
			repo: issue.repo,
			issueNumber: issue.number,
		});
		if (run !== undefined) {
			return refused(
				run.runId === null
					? words.fixAwaitingStart(name, run.workflow)
					: words.fixRunning(
							name,
							run.workflow,
							`https://github.com/${run.repo}/actions/runs/${run.runId}`,
						),
			);
		}
	}
	return { ok: true, pull, name };
}

/**
 * Has `fix-request.yml` change an open pull request of the channel's repository as a user asked
 * (`GitHubOperations.requestFix` with `pullFixRequest`), when {@link checkPullRequestFix} accepts it. The run
 * commits to the PR's own branch, so the PR is updated rather than replaced.
 *
 * @param input `instruction` is what to change; `login` the GitHub login of who asked.
 * @throws {ToolError} When it is refused, or with GitHub's reason when GitHub fails.
 * @feature change_request
 */
export async function fixPullRequest(
	deps: FixPullRequestDeps,
	input: FixTarget & { instruction: string; login: string },
): Promise<FixResult> {
	try {
		const { pull, name } = accepted(await checkPullRequestFix(deps, input));
		await deps.github.requestFix({
			repo: deps.repo,
			pull: input.pullNumber,
			request: pullFixRequest(input.instruction, input.login),
		});
		return { name, pullUrl: pull.url };
	} catch (error) {
		if (error instanceof GitHubError) {
			throw new ToolError(error.reason, { final: true });
		}
		throw error;
	}
}
