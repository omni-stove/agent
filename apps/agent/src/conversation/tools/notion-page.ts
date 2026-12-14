import { documentOriginOf } from "../../documents/origin";
import type {
	NotionPageAppender,
	NotionPageWriter,
} from "../../documents/types";
import type { ConversationTool, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { notionPageWords } from "./create-document-messages";
import {
	CREATE_NOTION_PAGE_PROPERTIES,
	type CreateNotionPageInput,
	type CreateNotionPageOutput,
	createNotionPage,
} from "./create-notion-page";

/** What `notion_page` does: `create` makes a new page under a parent, `append` adds to the end of a page. */
export type NotionPageOperation = "create" | "append";

const OPERATIONS: readonly NotionPageOperation[] = ["create", "append"];

/**
 * The input of `notion_page`, as the model sends it. `create` reads `parent_url`, `title` and `markdown` (as
 * `create_notion_page` does); `append` reads `page_url` and `markdown`.
 */
export interface NotionPageInput extends Partial<CreateNotionPageInput> {
	operation: NotionPageOperation;
	/** For `append`: the link to the page to add to. */
	page_url?: string;
}

/** What `notion_page` returns to the model: the lines to post, and the page's title and link. */
export type NotionPageOutput = CreateNotionPageOutput;

/**
 * Builds the conversation tool `notion_page`, which takes what to do with a Notion page as `operation`:
 *
 * - `create` creates a page under a page or database, as `create_notion_page` does.
 * - `append` adds Markdown after the last block of an existing page; nothing on the page is changed or removed.
 *
 * Both write as the integration, so what they write starts with one line that says the agent created or added it,
 * who asked and a link to the thread (`documentOriginOf`). Register it in the turn's `ToolRegistry` in place of
 * `create_notion_page`.
 *
 * @throws {ToolError} From `run`, for an unknown operation or an empty link, title or content (the model can fix it).
 * @throws {DocumentWriteError} From `run`, when the writer cannot create or add to the page.
 */
export function notionPageTool(deps: {
	writer: NotionPageWriter & NotionPageAppender;
}): ConversationTool<NotionPageInput, NotionPageOutput> {
	return {
		name: "notion_page",
		description: [
			"Create a new Notion page under a Notion page or database (`create`), or add content to the end of an existing Notion page (`append`).",
			"append never changes or removes what is on the page; use it only when the user asks to add to that page.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: { type: "string", enum: [...OPERATIONS] },
				parent_url: {
					...CREATE_NOTION_PAGE_PROPERTIES.parent_url,
					description: `For create: ${CREATE_NOTION_PAGE_PROPERTIES.parent_url.description}`,
				},
				title: {
					...CREATE_NOTION_PAGE_PROPERTIES.title,
					description: `For create: ${CREATE_NOTION_PAGE_PROPERTIES.title.description}`,
				},
				page_url: {
					type: "string",
					description: "For append: the link to the Notion page to add to.",
				},
				markdown: {
					...CREATE_NOTION_PAGE_PROPERTIES.markdown,
					description: `For both: ${CREATE_NOTION_PAGE_PROPERTIES.markdown.description} For append, only what to add.`,
				},
			},
			required: ["operation", "markdown"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "create":
					return createNotionPage(deps.writer, input, context);
				case "append":
					return appendNotionPage(deps.writer, input, context);
				default:
					throw new ToolError(
						notionPageWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}

async function appendNotionPage(
	writer: NotionPageAppender,
	input: NotionPageInput,
	context: ToolContext,
): Promise<NotionPageOutput> {
	const words = notionPageWords(context.locale);
	const pageUrl =
		typeof input.page_url === "string" ? input.page_url.trim() : "";
	if (pageUrl === "") {
		throw new ToolError(words.emptyPage);
	}
	const markdown = typeof input.markdown === "string" ? input.markdown : "";
	if (markdown.trim() === "") {
		throw new ToolError(words.emptyContent);
	}
	const page = await writer.append(
		{ pageUrl, markdown },
		context.user,
		await documentOriginOf(context),
	);
	return {
		reply: words.appended(page.title, page.url),
		title: page.title,
		url: page.url,
	};
}
