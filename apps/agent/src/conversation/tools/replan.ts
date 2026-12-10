import type { ThreadStore } from "../../questions/store";
import type {
	ConversationTool,
	GitHubOperations,
	IssueUnlinker,
	RequestEventLog,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { type ReplannableStatus, replan } from "../request-actions/replan";
import { requestWords } from "./request-messages";

export { REPLAN_HEADING, replanComment } from "../request-actions/replan";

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
	previous_status: ReplannableStatus;
	/**
	 * The manual issues detached from the parent issue (only after filing), as `#12`; those still open were closed
	 * as not planned.
	 */
	withdrawn_issues: string[];
}

/**
 * Builds the conversation tool `replan`, which starts the planner over on the parent issue of the thread's
 * latest request, with the user's `note` (why, and what to change) as a comment it reads (`replan` of the
 * request actions, which decides when it is refused). Only registered users may call it.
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
			const result = await replan(deps, {
				note,
				login: actor.user.githubLogin,
				threadId: context.threadId,
				locale: context.locale,
			});
			return {
				reply: words.replanning(result.issueUrl, result.withdrawnIssues),
				issue_url: result.issueUrl,
				comment_url: result.commentUrl,
				previous_status: result.previousStatus,
				withdrawn_issues: result.withdrawnIssues,
			};
		},
	};
}
