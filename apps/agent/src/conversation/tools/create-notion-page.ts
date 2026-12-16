import { documentOriginOf } from "../../documents/origin";
import type { NotionPageWriter } from "../../documents/types";
import type { ToolContext } from "../../types";
import { ToolError } from "../errors";
import { createNotionPageWords } from "./create-document-messages";

/** The input of `notion_page`'s `create`, as the model sends it. */
export interface CreateNotionPageInput {
	parent_url: string;
	title: string;
	markdown: string;
}

/** What `notion_page` returns to the model. */
export interface CreateNotionPageOutput {
	/** The lines to post to the thread. */
	reply: string;
	title: string;
	url: string;
}

/** The input schema's properties of `notion_page`'s `create`. */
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
 * Creates the page `input` asks for with `writer`, under a page or database linked in the thread, as the
 * integration rather than as the user, headed by the line of who asked in `context`'s thread (`documentOriginOf`),
 * and returns the reply that links it. `notion_page`'s `create` runs it.
 *
 * @throws {ToolError} When the link or title is empty.
 * @throws {DocumentWriteError} When the writer cannot create the page.
 * @feature notion_page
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
