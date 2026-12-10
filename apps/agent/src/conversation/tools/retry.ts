import type { ThreadStore } from "../../questions/store";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
	RequestEventLog,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { retry } from "../request-actions/retry";
import { requestWords } from "./request-messages";

export { RETRY_HEADING, retryComment } from "../request-actions/retry";

/** The input of `retry`, as the model sends it. */
export interface RetryInput {
	issue_number: number;
	instruction: string | null;
}

/** What `retry` returns to the model. */
export interface RetryOutput {
	/** The line to post to the thread. */
	reply: string;
	issue_url: string;
	/** The worker label taken off and put back on. */
	label: string;
	/** The comments that wrote the instruction down: on the issue first, then on its open PRs. */
	comment_urls: string[];
}

/**
 * Builds the conversation tool `retry`, which starts issue-worker again on a child issue of the thread's request
 * (the parent issue when the request has no children), with the user's instruction when given (`retry` of the
 * request actions, which decides when it is refused). Only registered users may call it. Register it in the
 * turn's `ToolRegistry`.
 *
 * @param deps `store` is the thread's SQLite; `runs` the run ledger (D1's `runs`); `events` where the event is
 *   recorded.
 */
export function retryTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	runs: IssueRunLookup;
	users: UserRegistry;
	events: RequestEventLog;
}): ConversationTool<RetryInput, RetryOutput> {
	return {
		name: "retry",
		description: [
			"Start the issue worker again on one issue of this thread's request: a child issue, or the parent issue",
			"when the request has no children. When you do not know which issue is meant, call read_tree first.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				issue_number: {
					type: "integer",
					description:
						"The number of the issue to retry; never a pull request's number.",
				},
				instruction: {
					type: ["string", "null"],
					description:
						"What the user wants done differently, self-contained, in the user's language; null when they only ask to run it again.",
				},
			},
			required: ["issue_number", "instruction"],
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
			const result = await retry(deps, {
				issueNumber: input.issue_number,
				instruction: input.instruction,
				login: actor.user.githubLogin,
				threadId: context.threadId,
				locale: context.locale,
			});
			return {
				reply: requestWords(context.locale).retrying(
					result.name,
					result.label,
					result.issueUrl,
					result.instructed,
				),
				issue_url: result.issueUrl,
				label: result.label,
				comment_urls: result.commentUrls,
			};
		},
	};
}
