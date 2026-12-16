import { PLANNING_LABEL } from "../../github/parent-issue";
import type { ThreadStore } from "../../questions/store";
import type {
	ConversationTool,
	GitHubOperations,
	RequestEventLog,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { requestWords } from "./request-messages";
import { Steps } from "./steps";

/** The input of `cancel_request`: nothing, as it cancels the thread's latest request. */
export type CancelRequestInput = Record<string, never>;

/** What `cancel_request` returns to the model. */
export interface CancelRequestOutput {
	/** The line to post to the thread: 「依頼を取り消しました」 and the parent issue's link. */
	reply: string;
	issue_url: string;
}

/**
 * Builds the conversation tool `cancel_request`, which drops the thread's latest request while it is being
 * planned (also after the planner failed) or waits for answers: `planning` is removed from the parent issue, the
 * issue is closed as not planned, and the request becomes `cancelled`, which no longer keeps the thread from a
 * new request (see `ThreadStore.openRequest`).
 *
 * A filed request is refused: closing its issues and turning its PRs back to drafts is left to the user.
 *
 * The request is moved only after GitHub is done, so that the thread cannot open another request while the
 * parent issue may still be planned; if a step fails, the request is left as it was and the error names the
 * steps done. Calling the tool again repeats them, which GitHub takes as no change.
 *
 * The call that moves the request to `cancelled` records a `cancelled` event in `deps.events`, with the status it
 * left as `detail`.
 *
 * @feature cancel_request
 */
export function cancelRequestTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	events: RequestEventLog;
}): ConversationTool<CancelRequestInput, CancelRequestOutput> {
	return {
		name: "cancel_request",
		description: ["Cancel this thread's request."].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			const words = requestWords(context.locale);
			const request = deps.store.latestRequest();
			if (request === null || request.status === "cancelled") {
				throw new ToolError(words.nothingToCancel, { final: true });
			}
			if (request.status === "filed") {
				throw new ToolError(words.filedCannotCancel, { final: true });
			}
			if (request.issueNumber === null) {
				throw new ToolError(words.parentBeingCreated, { final: true });
			}
			const { repo } = request;
			const status = request.status;
			const issue = request.issueNumber;
			const url = `https://github.com/${repo}/issues/${issue}`;
			const steps = new Steps(context.locale);
			try {
				await steps.run(words.removedLabel(PLANNING_LABEL), () =>
					deps.github.removeLabel({ repo, issue, label: PLANNING_LABEL }),
				);
				await steps.run(words.closedNotPlanned, () =>
					deps.github.closeIssue({ repo, issue, reason: "not_planned" }),
				);
			} catch (error) {
				throw steps.failed(
					error,
					words.cancelStopped(url),
					words.cancelStillOpen(status),
				);
			}
			const moved =
				deps.store.transition(request.id, "planning", "cancelled") ||
				deps.store.transition(request.id, "waiting", "cancelled");
			if (!moved && deps.store.request(request.id)?.status !== "cancelled") {
				throw new ToolError(words.filedWhileCancelling(url), { final: true });
			}
			// A call that found the request already cancelled by another turn adds nothing to count.
			if (moved) {
				await deps.events.record({
					threadId: context.threadId,
					repo,
					issueNumber: issue,
					kind: "cancelled",
					detail: { from: request.status },
				});
			}
			return { reply: words.cancelled(url), issue_url: url };
		},
	};
}
