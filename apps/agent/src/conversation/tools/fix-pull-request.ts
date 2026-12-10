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
import { fixPullRequest } from "../request-actions/fix-pull-request";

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
 * channel's repository as a user asked in the thread (`fixPullRequest` of the request actions, which decides when
 * it is refused). Only registered users may call it.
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
			const result = await fixPullRequest(deps, {
				repo: input.repo,
				pullNumber: input.pull_number,
				instruction: input.instruction,
				login: actor.user.githubLogin,
				locale: context.locale,
			});
			return {
				reply: pullsWords(context.locale).fixStarted(
					result.name,
					result.pullUrl,
				),
				pull_url: result.pullUrl,
			};
		},
	};
}
