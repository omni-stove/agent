import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
	IssueThreadLookup,
	RepoName,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { amendIssue } from "../request-actions/amend-issue";
import { requestWords } from "./request-messages";

export { AMEND_HEADING, amendedBody } from "../request-actions/amend-issue";

/** The input of `amend_issue`, as the model sends it. */
export interface AmendIssueInput {
	/** `owner/name` of the issue's repo, or `null` for the channel's repo. */
	repo: string | null;
	issue_number: number;
	/** What is wrong in the issue and what is right, as a self-contained statement. */
	correction: string;
}

/** What `amend_issue` returns to the model. */
export interface AmendIssueOutput {
	/** The lines to post to the thread. */
	reply: string;
	issue_url: string;
}

/**
 * Builds the conversation tool `amend_issue`, which appends a correction to the body of a child or manual issue
 * the agent filed for any thread's request (`amendIssue` of the request actions, which decides when it is
 * refused). The issue may belong to another thread's request: the user often points at an issue from a new
 * thread. Only registered users may call it. Register it in the turn's `ToolRegistry`.
 *
 * @param deps `repo` is the channel's repo, used when the input names none (`null` for an unbound channel);
 *   `links` finds the issue's request (D1's `issue_links`); `runs` the run ledger (D1's `runs`).
 */
export function amendIssueTool(deps: {
	github: GitHubOperations;
	users: UserRegistry;
	links: Pick<IssueThreadLookup, "find">;
	runs: IssueRunLookup;
	repo: RepoName | null;
}): ConversationTool<AmendIssueInput, AmendIssueOutput> {
	return {
		name: "amend_issue",
		description: [
			"Correct an issue already filed, of this thread's request or of another thread's. When it is refused,",
			"never file the correction as a new request with propose_plan.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				repo: {
					type: ["string", "null"],
					description:
						"owner/name of the issue's repository; null when the user gives only a number.",
				},
				issue_number: {
					type: "integer",
				},
				correction: {
					type: "string",
					description:
						"What is wrong in the issue and what is right, self-contained, in the user's language.",
				},
			},
			required: ["repo", "issue_number", "correction"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = requestWords(context.locale);
			const correction =
				typeof input.correction === "string" ? input.correction.trim() : "";
			if (correction === "") {
				throw new ToolError(words.emptyCorrection);
			}
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const result = await amendIssue(deps, {
				repo: input.repo,
				issueNumber: input.issue_number,
				correction,
				login: actor.user.githubLogin,
				locale: context.locale,
			});
			return {
				reply: words.amended(result.name, result.issueUrl, result.ranBefore),
				issue_url: result.issueUrl,
			};
		},
	};
}
