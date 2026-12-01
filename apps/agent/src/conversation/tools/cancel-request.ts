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
 */
export function cancelRequestTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	events: RequestEventLog;
}): ConversationTool<CancelRequestInput, CancelRequestOutput> {
	return {
		name: "cancel_request",
		description: [
			"Cancel this thread's request while it is being planned or waits for answers: the planner is stopped and",
			"the parent issue is closed as not planned, so that a new request can be made in the thread. Call it only",
			"when the user clearly asks to drop the request. A request whose issues are filed cannot be cancelled",
			"with it. After it succeeds, post `reply` as it is.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const request = deps.store.latestRequest();
			if (request === null || request.status === "cancelled") {
				throw new ToolError("このスレッドには取り消せる依頼がありません");
			}
			if (request.status === "filed") {
				throw new ToolError(
					"起票済みの依頼は取り消せません。子 Issue を閉じる・PR を draft に戻すのは GitHub で行ってください",
				);
			}
			if (request.issueNumber === null) {
				throw new ToolError(
					"親 Issue を作っている途中です。少し待ってからやり直してください",
				);
			}
			const { repo } = request;
			const issue = request.issueNumber;
			const url = `https://github.com/${repo}/issues/${issue}`;
			const steps = new Steps();
			try {
				await steps.run(`${PLANNING_LABEL} を外した`, () =>
					deps.github.removeLabel({ repo, issue, label: PLANNING_LABEL }),
				);
				await steps.run("親 Issue を not_planned で閉じた", () =>
					deps.github.closeIssue({ repo, issue, reason: "not_planned" }),
				);
			} catch (error) {
				throw steps.failed(
					error,
					`依頼（${url}）の取り消しは途中で止まりました`,
					`依頼は${request.status === "waiting" ? "回答待ち" : "計画中"}のままです。もう一度取り消しを頼んでください`,
				);
			}
			const moved =
				deps.store.transition(request.id, "planning", "cancelled") ||
				deps.store.transition(request.id, "waiting", "cancelled");
			if (!moved && deps.store.request(request.id)?.status !== "cancelled") {
				throw new ToolError(
					`親 Issue ${url} は閉じましたが、その間に planner が子 Issue を起票したため、依頼は起票済みになりました。子 Issue を閉じるのは GitHub で行ってください`,
				);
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
			return { reply: `依頼を取り消しました: ${url}`, issue_url: url };
		},
	};
}
