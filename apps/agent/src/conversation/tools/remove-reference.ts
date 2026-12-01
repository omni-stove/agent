import type { ReferenceLedger } from "../../references/types";
import type { ConversationTool, RepoName, UserRegistry } from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";

/** The input of `remove_reference`, as the model sends it. */
export interface RemoveReferenceInput {
	url: string;
}

/** What `remove_reference` returns to the model. */
export interface RemoveReferenceOutput {
	/** The lines to post to the thread. */
	reply: string;
	title: string;
	url: string;
}

/**
 * Builds the conversation tool `remove_reference`, which removes a material from the thread's request's
 * parent issue, with its original, so the planner does not read it the next time it plans. It does not
 * plan again: the material stops counting from the next planner run, whatever starts it.
 *
 * Offer it only while the thread's request has a parent issue that is being planned or waits for answers;
 * once the issues are filed, removing a material would not change the plan.
 *
 * @param deps `issue` is the request's parent issue.
 * @throws {ToolError} From `run`, when the caller is not registered, the URL is empty, or no material of the
 *   issue has that URL.
 */
export function removeReferenceTool(deps: {
	ledger: ReferenceLedger;
	users: UserRegistry;
	issue: { repo: RepoName; issueNumber: number };
}): ConversationTool<RemoveReferenceInput, RemoveReferenceOutput> {
	return {
		name: "remove_reference",
		description: [
			"Remove a material from the thread's request, so the planner no longer reads it from the next time it",
			"plans. It does not plan again. Call it when the user asks to drop a material; pass its link exactly as",
			"list_references shows it. After it succeeds, post `reply` as it is.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				url: {
					type: "string",
					description:
						"The link of the material to remove, as list_references shows it.",
				},
			},
			required: ["url"],
			additionalProperties: false,
		},
		async run(input, context) {
			const url = typeof input.url === "string" ? input.url.trim() : "";
			if (url === "") {
				throw new ToolError("外す資料のリンクが空です");
			}
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const removed = await deps.ledger.remove(deps.issue, url);
			if (removed === null) {
				throw new ToolError(
					`${url} はこの依頼の判断材料に登録されていないため外せません。判断材料の一覧にあるリンクで指定してください`,
				);
			}
			return {
				reply: `判断材料から外しました: ${removed.title}\n次に計画するときからこの資料は使いません`,
				title: removed.title,
				url: removed.url,
			};
		},
	};
}
