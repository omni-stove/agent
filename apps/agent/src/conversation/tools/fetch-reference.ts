import type { ReferenceLedger, ReferenceReader } from "../../references/types";
import type { ConversationTool, RepoName, UserRegistry } from "../../types";
import { checkRegistered } from "../../users/access";
import { attachmentSnapshot } from "../attachments";
import { ToolError } from "../errors";
import type { ThreadFileDownloader } from "./create-freee-expense";

/** The input of `fetch_reference`, as the model sends it. */
export interface FetchReferenceInput {
	/** A link to read; omitted when `file` is given. */
	url?: string;
	/** The number (from 1) of one of the turn's files; omitted when `url` is given. */
	file?: number;
}

/** What `fetch_reference` returns to the model. */
export interface FetchReferenceOutput {
	/** The line to post to the thread. */
	reply: string;
	title: string;
	/** `true` when the URL was already a material of the issue and was read again. */
	refreshed: boolean;
}

/**
 * Builds the conversation tool `fetch_reference`, which reads a material from a link with the caller's
 * permissions, or downloads one of the turn's attached files, and adds its original to the thread's parent
 * issue, for the planner to read the next time it plans. Reading a link already added reads it again and replaces the original (「読み直して」).
 *
 * Offer it only while the thread's request has a parent issue that is being planned or waits for answers;
 * materials given with the request itself go through `propose_plan`'s `reference_urls`.
 *
 * @param deps `issue` is the request's parent issue.
 */
export function fetchReferenceTool(deps: {
	reader: ReferenceReader;
	ledger: ReferenceLedger;
	files: ThreadFileDownloader;
	users: UserRegistry;
	issue: { repo: RepoName; issueNumber: number };
}): ConversationTool<FetchReferenceInput, FetchReferenceOutput> {
	return {
		name: "fetch_reference",
		description: [
			"Read a material from a link (a Slack thread, a Notion page or database, a Google Docs, Sheets, Slides",
			"or Drive file, a Figma frame, or a Sentry issue) or from a file in <files> in full and add it to the parent issue of the thread's",
			"request, so the planner reads it the next time it plans. Call it when the user gives a link or a file as",
			"material for the request, or asks to read a link again (「読み直して」). Pass either the link as the user",
			"wrote it in url, or the file's number in file.",
			"After it succeeds, post `reply` as it is.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				url: {
					type: "string",
					description:
						"The link to the material, exactly as it appears in the posts. Omit when passing file.",
				},
				file: {
					type: "integer",
					description:
						"The number in <files> of the attached file to add. Omit when passing url.",
				},
			},
			required: [],
			additionalProperties: false,
		},
		async run(input, context) {
			const url = typeof input.url === "string" ? input.url.trim() : "";
			const file = Number.isInteger(input.file) ? input.file : undefined;
			if (url === "" && file === undefined) {
				throw new ToolError("資料のリンクが空です");
			}
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const snapshot =
				file === undefined
					? await deps.reader.read(url, context.user)
					: await attachmentSnapshot(deps.files, context.files, file);
			const stored = await deps.ledger.add(deps.issue, snapshot);
			const verb = stored.refreshed ? "読み直しました" : "判断材料に足しました";
			return {
				reply: `${verb}: ${stored.title}\nplanner は次に計画するときにこの資料を読みます`,
				title: stored.title,
				refreshed: stored.refreshed,
			};
		},
	};
}
