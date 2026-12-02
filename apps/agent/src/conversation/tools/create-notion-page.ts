import type { NotionPageWriter } from "../../documents/types";
import type { ConversationTool } from "../../types";
import { ToolError } from "../errors";
import { createNotionPageWords } from "./create-document-messages";

/** The input of `create_notion_page`, as the model sends it. */
export interface CreateNotionPageInput {
	parent_url: string;
	title: string;
	markdown: string;
}

/** What `create_notion_page` returns to the model. */
export interface CreateNotionPageOutput {
	/** The lines to post to the thread. */
	reply: string;
	title: string;
	url: string;
}

/**
 * Builds the conversation tool `create_notion_page`, which creates a Notion page under a page or database
 * linked in the thread, with content the model writes in Markdown from the posts. The page is
 * created by the integration, not as the user.
 *
 * @throws {ToolError} From `run`, when the link or title is empty.
 * @throws {DocumentWriteError} From `run`, when the writer cannot create the page.
 */
export function createNotionPageTool(deps: {
	writer: NotionPageWriter;
}): ConversationTool<CreateNotionPageInput, CreateNotionPageOutput> {
	return {
		name: "create_notion_page",
		description: [
			"Create a new Notion page under a Notion page or database.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				parent_url: {
					type: "string",
					description:
						"The link to the Notion page or database to create the page under.",
				},
				title: {
					type: "string",
					description: "The title of the new page, as plain text.",
				},
				markdown: {
					type: "string",
					description:
						"The content of the page in Markdown: headings (#, ##, ###), paragraphs, bullet, numbered and checkbox lists, fenced code blocks, quotes, horizontal rules, pipe tables, **bold**, *italic*, ~~strikethrough~~, `code` and [links](https://...). Do not repeat the title as a heading.",
				},
			},
			required: ["parent_url", "title", "markdown"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = createNotionPageWords(context.locale);
			const parentUrl =
				typeof input.parent_url === "string" ? input.parent_url.trim() : "";
			if (parentUrl === "") {
				throw new ToolError(words.emptyParent);
			}
			const title = typeof input.title === "string" ? input.title.trim() : "";
			if (title === "") {
				throw new ToolError(words.emptyTitle);
			}
			const markdown = typeof input.markdown === "string" ? input.markdown : "";
			const created = await deps.writer.create(
				{ parentUrl, title, markdown },
				context.user,
			);
			return {
				reply: words.created(created.title, created.url),
				title: created.title,
				url: created.url,
			};
		},
	};
}
