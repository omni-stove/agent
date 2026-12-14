import { documentOriginOf } from "../../documents/origin";
import type {
	GoogleDocAppender,
	GoogleFileWriter,
} from "../../documents/types";
import type { ConversationTool, ToolContext } from "../../types";
import { ToolError } from "../errors";
import { googleDocWords } from "./create-document-messages";
import {
	CREATE_GOOGLE_DOC_PROPERTIES,
	type CreateGoogleDocInput,
	type CreateGoogleFileOutput,
	createGoogleDoc,
} from "./create-google-file";

/** What `google_doc` does: `create` makes a new file, `append` adds to the end of an existing one. */
export type GoogleDocOperation = "create" | "append";

const OPERATIONS: readonly GoogleDocOperation[] = ["create", "append"];

/**
 * The input of `google_doc`, as the model sends it. `create` reads `title` and `markdown` (as `create_google_doc`
 * does); `append` reads `document_url` and `markdown`.
 */
export interface GoogleDocInput extends Partial<CreateGoogleDocInput> {
	operation: GoogleDocOperation;
	/** For `append`: the link to the Google Docs file to add to. */
	document_url?: string;
}

/** What `google_doc` returns to the model: the lines to post, and the file's title and link. */
export type GoogleDocOutput = CreateGoogleFileOutput;

/**
 * Builds the conversation tool `google_doc`, which takes what to do with a Google Docs file as `operation`, with
 * the requester's linked Google account:
 *
 * - `create` creates a file in their Drive from Markdown, as `create_google_doc` does.
 * - `append` adds Markdown at the end of an existing file they can edit; nothing in it is changed or removed.
 *
 * What they write starts with one line that says the agent created or added it, who asked and a link to the thread
 * (`documentOriginOf`). Register it in the turn's `ToolRegistry` in place of `create_google_doc`.
 *
 * @throws {ToolError} From `run`, for an unknown operation or an empty title, link or content (the model can fix
 *   it).
 * @throws {DocumentWriteError} From `run`, when the writer cannot create or add to the file, including when the
 *   user has not granted editing documents, whose reason asks them to link Google again.
 */
export function googleDocTool(deps: {
	writer: GoogleFileWriter & GoogleDocAppender;
}): ConversationTool<GoogleDocInput, GoogleDocOutput> {
	return {
		name: "google_doc",
		description: [
			"Create a new Google Docs file from Markdown (`create`), or add Markdown to the end of an existing Google Docs file (`append`).",
			"Markdown may have headings, lists, checkboxes, tables, code blocks, quotes, bold, italic, strikethrough and links.",
			"append never changes or removes what is in the file; use it only when the user asks to add to that file.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: { type: "string", enum: [...OPERATIONS] },
				title: {
					...CREATE_GOOGLE_DOC_PROPERTIES.title,
					description: `For create: ${CREATE_GOOGLE_DOC_PROPERTIES.title.description}`,
				},
				document_url: {
					type: "string",
					description:
						"For append: the link to the Google Docs file to add to (https://docs.google.com/document/d/...).",
				},
				markdown: {
					type: "string",
					description:
						"For create, the document's content in Markdown, without the title as a first heading unless wanted. For append, only what to add.",
				},
			},
			required: ["operation", "markdown"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "create":
					return createGoogleDoc(deps.writer, input, context);
				case "append":
					return appendGoogleDoc(deps.writer, input, context);
				default:
					throw new ToolError(
						googleDocWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}

async function appendGoogleDoc(
	writer: GoogleDocAppender,
	input: GoogleDocInput,
	context: ToolContext,
): Promise<GoogleDocOutput> {
	const words = googleDocWords(context.locale);
	const documentUrl =
		typeof input.document_url === "string" ? input.document_url.trim() : "";
	if (documentUrl === "") {
		throw new ToolError(words.emptyDocument);
	}
	const markdown = typeof input.markdown === "string" ? input.markdown : "";
	if (markdown.trim() === "") {
		throw new ToolError(words.emptyContent);
	}
	const document = await writer.appendDocument(
		{ documentUrl, markdown },
		context.user,
		await documentOriginOf(context),
	);
	return {
		reply: words.appended(document.title, document.url),
		title: document.title,
		url: document.url,
	};
}
