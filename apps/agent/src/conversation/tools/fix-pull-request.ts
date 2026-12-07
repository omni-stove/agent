import { pullFixRequest } from "../../decisions/github-asks";
import { GitHubError } from "../../github/errors";
import { pullsWords } from "../../pulls/messages";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
	RepoName,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";

/** The input of `fix_pull_request`, as the model sends it. */
export interface FixPullRequestInput {
	/** `owner/name` of a linked pull request; `null` for the channel's repository. */
	repo: string | null;
	pull_number: number;
	instruction: string;
}

/** What `fix_pull_request` returns to the model. */
export interface FixPullRequestOutput {
	/** The line to post to the thread. */
	reply: string;
	pull_url: string;
}

/**
 * Builds the conversation tool `fix_pull_request`, which has `fix-request.yml` change an open pull request of the
 * channel's repository as a user asked in the thread (`GitHubOperations.requestFix` with {@link pullFixRequest}).
 * The run commits to the PR's own branch, so the PR is updated rather than replaced.
 *
 * Refused before anything is asked of GitHub: a PR of another repo, a closed one, one whose branch is in a fork,
 * one already being fixed by `fix-request.yml`, and one whose closing issues have a planner or issue-worker run in
 * flight, which would push to the same branch. Only registered users may call it.
 *
 * Offer it in a bound channel, in the turn's `ToolRegistry`.
 *
 * @param deps `repo` is the channel's repo; `runs` the run ledger (D1's `runs`).
 */
export function fixPullRequestTool(deps: {
	github: GitHubOperations;
	users: UserRegistry;
	runs: IssueRunLookup;
	repo: RepoName;
}): ConversationTool<FixPullRequestInput, FixPullRequestOutput> {
	return {
		name: "fix_pull_request",
		description: [
			"Have an agent change an open pull request of the channel's repository as the user asks, by committing to",
			"its branch: review feedback, a change of approach, a bug in it, or resolving its conflicts and CI failures.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				repo: {
					type: ["string", "null"],
					description:
						"owner/name when the posts link the pull request, otherwise null.",
				},
				pull_number: {
					type: "integer",
					description: "The number of the pull request; never an issue's.",
				},
				instruction: {
					type: "string",
					description:
						"What to change, self-contained, in the user's language, with what the posts and <history> say of it.",
				},
			},
			required: ["repo", "pull_number", "instruction"],
			additionalProperties: false,
		},
		async run(input, context) {
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const words = pullsWords(context.locale);
			const name = `PR #${input.pull_number}`;
			if (
				input.repo !== null &&
				input.repo.toLowerCase() !== deps.repo.toLowerCase()
			) {
				throw new ToolError(
					words.fixOtherRepo(`${input.repo}#${input.pull_number}`, deps.repo),
				);
			}
			const ref = { repo: deps.repo, pull: input.pull_number };
			try {
				const pull = await deps.github.getOpenPullRequest(ref);
				if (pull === null) {
					throw new ToolError(words.closed(name));
				}
				if (pull.crossRepository) {
					throw new ToolError(words.fork(name));
				}
				if (pull.fixRequested) {
					throw new ToolError(words.refixing(name));
				}
				for (const issue of await deps.github.listClosingIssues(ref)) {
					const [run] = await deps.runs.activeOn({
						repo: issue.repo,
						issueNumber: issue.number,
					});
					if (run !== undefined) {
						throw new ToolError(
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
				await deps.github.requestFix({
					...ref,
					request: pullFixRequest(input.instruction, actor.user.githubLogin),
				});
				return { reply: words.fixStarted(name, pull.url), pull_url: pull.url };
			} catch (error) {
				if (error instanceof GitHubError) {
					throw new ToolError(error.reason);
				}
				throw error;
			}
		},
	};
}
