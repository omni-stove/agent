import type { ReferenceLedger } from "../../references/types";
import type { ConversationTool, RepoName, UserRegistry } from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { requestWords } from "./request-messages";

/** The input of `list_references`; it takes none. */
export type ListReferencesInput = Record<string, never>;

/** What `list_references` returns to the model. */
export interface ListReferencesOutput {
	/** The lines to post to the thread. */
	reply: string;
	/** The materials in the order the planner reads them. */
	references: { title: string; url: string }[];
}

/**
 * Builds the conversation tool `list_references`, which lists the materials the planner reads for the
 * thread's request: those on its parent issue, in the order they were registered, with their titles and URLs.
 *
 * Offer it whenever the thread's request has a parent issue, whatever its status: seeing what the plan was
 * made from is useful after the issue is filed too. Only a registered user may call it; an unregistered caller is
 * refused.
 *
 * @param deps `users` is the registry the caller is checked in; `issue` the request's parent issue.
 */
export function listReferencesTool(deps: {
	ledger: ReferenceLedger;
	users: UserRegistry;
	issue: { repo: RepoName; issueNumber: number };
}): ConversationTool<ListReferencesInput, ListReferencesOutput> {
	return {
		name: "list_references",
		description: [
			"List the materials of the thread's request with their titles and links.",
		].join(" "),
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
				throw new ToolError(actor.reason);
			}
			const words = requestWords(context.locale);
			const references = (await deps.ledger.list(deps.issue)).map(
				({ title, url }) => ({ title, url }),
			);
			return {
				reply:
					references.length === 0
						? words.noReferences
						: [
								words.referencesHeading,
								...references.map(
									(reference, index) =>
										`${index + 1}. ${reference.title} ${reference.url}`,
								),
							].join("\n"),
				references,
			};
		},
	};
}
