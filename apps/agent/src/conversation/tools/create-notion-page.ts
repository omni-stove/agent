import type { NotionPageWriter } from "../../documents/types";
import type { ConversationTool, UserRegistry } from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";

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
 * linked in the thread, with content the model writes in Markdown from the posts. Only registered users can
 * use it; the page is created by the integration, not as the user.
 *
 * @throws {ToolError} From `run`, when the caller is not registered or the link or title is empty.
 * @throws {DocumentWriteError} From `run`, when the writer cannot create the page.
 */
export function createNotionPageTool(deps: {
	writer: NotionPageWriter;
	users: UserRegistry;
}): ConversationTool<CreateNotionPageInput, CreateNotionPageOutput> {
	return {
		name: "create_notion_page",
		description: [
			"Create a new Notion page under a Notion page or database, when the user asks for one.",
			"It needs the link to the parent page or database: if no post in the thread has one, do not call it;",
			"ask the user for the link to the page or database to create it under. Write the content only from",
			"what was written in the thread, without adding facts of your own. It cannot edit or add to an existing page;",
			"say so if the user asks for that. After it succeeds, post `reply` as it is.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				parent_url: {
					type: "string",
					description:
						"The link to the Notion page or database to create the page under, exactly as it appears in the posts.",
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
			const parentUrl =
				typeof input.parent_url === "string" ? input.parent_url.trim() : "";
			if (parentUrl === "") {
				throw new ToolError(
					"親にする Notion のページかデータベースのリンクが空です",
				);
			}
			const title = typeof input.title === "string" ? input.title.trim() : "";
			if (title === "") {
				throw new ToolError("ページのタイトルが空です");
			}
			const markdown = typeof input.markdown === "string" ? input.markdown : "";
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const created = await deps.writer.create(
				{ parentUrl, title, markdown },
				context.user,
			);
			return {
				reply: `Notion にページを作りました: ${created.title}\n${created.url}`,
				title: created.title,
				url: created.url,
			};
		},
	};
}
