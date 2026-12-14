import { documentOriginOf } from "../../documents/origin";
import type { NotionPageWriter } from "../../documents/types";
import type { ConversationTool, ToolContext } from "../../types";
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

/** The input schema's properties of creating a page, shared by `create_notion_page` and `notion_page`. */
export const CREATE_NOTION_PAGE_PROPERTIES = {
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
} as const;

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
			properties: CREATE_NOTION_PAGE_PROPERTIES,
			required: ["parent_url", "title", "markdown"],
			additionalProperties: false,
		},
		run: (input, context) => createNotionPage(deps.writer, input, context),
	};
}

/**
 * Creates the page `input` asks for with `writer`, headed by the line of who asked in `context`'s thread
 * (`documentOriginOf`), and returns the reply that links it.
 *
 * @throws {ToolError} When the link or title is empty.
 * @throws {DocumentWriteError} When the writer cannot create the page.
 */
export async function createNotionPage(
	writer: NotionPageWriter,
	input: Partial<CreateNotionPageInput>,
	context: ToolContext,
): Promise<CreateNotionPageOutput> {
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
	const created = await writer.create(
		{ parentUrl, title, markdown },
		context.user,
		await documentOriginOf(context),
	);
	return {
		reply: words.created(created.title, created.url),
		title: created.title,
		url: created.url,
	};
}
