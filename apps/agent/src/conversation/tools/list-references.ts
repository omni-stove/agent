import type { ReferenceLedger } from "../../references/types";
import type { ConversationTool, RepoName } from "../../types";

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
 * made from is useful after the issue is filed too.
 *
 * @param deps `issue` is the request's parent issue.
 */
export function listReferencesTool(deps: {
	ledger: ReferenceLedger;
	issue: { repo: RepoName; issueNumber: number };
}): ConversationTool<ListReferencesInput, ListReferencesOutput> {
	return {
		name: "list_references",
		description: [
			"List the materials the planner reads for the thread's request (those added with propose_plan's",
			"reference_urls or fetch_reference), in the order they were added, with their titles and links. Call it",
			"when the user asks what materials the request has. Post `reply` as it is.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run() {
			const references = (await deps.ledger.list(deps.issue)).map(
				({ title, url }) => ({ title, url }),
			);
			return {
				reply:
					references.length === 0
						? "この依頼の判断材料はまだありません"
						: [
								"この依頼の判断材料（planner が読む順）:",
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
