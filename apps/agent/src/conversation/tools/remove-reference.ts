import type { ReferenceLedger } from "../../references/types";
import type { ConversationTool, RepoName, UserRegistry } from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { requestWords } from "./request-messages";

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
 * @feature remove_reference
 */
export function removeReferenceTool(deps: {
	ledger: ReferenceLedger;
	users: UserRegistry;
	issue: { repo: RepoName; issueNumber: number };
}): ConversationTool<RemoveReferenceInput, RemoveReferenceOutput> {
	return {
		name: "remove_reference",
		description: ["Remove a material from the thread's request."].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				url: {
					type: "string",
				},
			},
			required: ["url"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = requestWords(context.locale);
			const url = typeof input.url === "string" ? input.url.trim() : "";
			if (url === "") {
				throw new ToolError(words.emptyRemovedLink);
			}
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			const removed = await deps.ledger.remove(deps.issue, url);
			if (removed === null) {
				throw new ToolError(words.referenceNotRegistered(url));
			}
			return {
				reply: words.referenceRemoved(removed.title),
				title: removed.title,
				url: removed.url,
			};
		},
	};
}
