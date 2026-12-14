import { documentOriginOf } from "../../documents/origin";
import type {
	CreatedGoogleFile,
	GoogleFileWriter,
} from "../../documents/types";
import type { ConversationTool, ToolContext } from "../../types";
import { ToolError } from "../errors";
import {
	createGoogleFileWords,
	type GoogleFileKind,
} from "./create-document-messages";

type Words = ReturnType<typeof createGoogleFileWords>;

/** The input of `create_google_doc`, as the model sends it. */
export interface CreateGoogleDocInput {
	title: string;
	markdown: string;
}

/** The input of `create_google_sheet`, as the model sends it. */
export interface CreateGoogleSheetInput {
	title: string;
	sheets: { title: string; rows: string[][] }[];
}

/** The input of `create_google_slides`, as the model sends it. */
export interface CreateGoogleSlidesInput {
	title: string;
	slides: { title: string; body: string }[];
}

/** What the `create_google_*` tools return to the model. */
export interface CreateGoogleFileOutput {
	/** The lines to post to the thread. */
	reply: string;
	/** The name of the file as Google created it. */
	title: string;
	/** The URL that opens the file in the browser. */
	url: string;
}

interface Deps {
	writer: GoogleFileWriter;
}

const TITLE_SCHEMA = {
	type: "string",
	description: "The name of the file.",
} as const;

/** The input schema's properties of creating a Google Docs file, shared by `create_google_doc` and `google_doc`. */
export const CREATE_GOOGLE_DOC_PROPERTIES = {
	title: TITLE_SCHEMA,
	markdown: {
		type: "string",
		description:
			"The document's content in Markdown, without the title as a first heading unless wanted.",
	},
} as const;

/**
 * Builds the conversation tool `create_google_doc`, with which a user has a Google Docs file
 * written from Markdown in their own Drive.
 */
export function createGoogleDocTool(
	deps: Deps,
): ConversationTool<CreateGoogleDocInput, CreateGoogleFileOutput> {
	return {
		name: "create_google_doc",
		description: [
			"Create a new Google Docs file from Markdown (headings, lists, checkboxes, tables, code blocks, quotes,",
			"bold, italic, strikethrough and links).",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: CREATE_GOOGLE_DOC_PROPERTIES,
			required: ["title", "markdown"],
			additionalProperties: false,
		},
		run: (input, context) => createGoogleDoc(deps.writer, input, context),
	};
}

/**
 * Creates the Google Docs file `input` asks for in the requester's Drive with `writer`, headed by the line of who
 * asked in `context`'s thread (`documentOriginOf`), and returns the reply that links it.
 *
 * @throws {ToolError} When the title or the content is empty.
 * @throws {DocumentWriteError} When the writer cannot create the file.
 */
export async function createGoogleDoc(
	writer: GoogleFileWriter,
	input: Partial<CreateGoogleDocInput>,
	context: ToolContext,
): Promise<CreateGoogleFileOutput> {
	const words = createGoogleFileWords(context.locale);
	const title = requireTitle(input.title, words);
	const markdown = typeof input.markdown === "string" ? input.markdown : "";
	if (markdown.trim() === "") {
		throw new ToolError(words.emptyDocument);
	}
	const created = await writer.createDocument(
		{ title, markdown },
		context.user,
		await documentOriginOf(context),
	);
	return output("document", created, words);
}

/**
 * Builds the conversation tool `create_google_sheet`, with which a user has a Google Sheets file
 * with the given sheets and rows created in their own Drive.
 */
export function createGoogleSheetTool(
	deps: Deps,
): ConversationTool<CreateGoogleSheetInput, CreateGoogleFileOutput> {
	return {
		name: "create_google_sheet",
		description: [
			"Create a new Google Sheets file of one or more sheets of rows. Cells are read as if typed.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				title: TITLE_SCHEMA,
				sheets: {
					type: "array",
					minItems: 1,
					items: {
						type: "object",
						properties: {
							title: {
								type: "string",
								description: "The sheet's name, unique in the file.",
							},
							rows: {
								type: "array",
								description: "The rows from the top-left cell.",
								items: { type: "array", items: { type: "string" } },
							},
						},
						required: ["title", "rows"],
						additionalProperties: false,
					},
				},
			},
			required: ["title", "sheets"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = createGoogleFileWords(context.locale);
			const title = requireTitle(input.title, words);
			const sheets = parseSheets(input.sheets, words);
			const created = await deps.writer.createSpreadsheet(
				{ title, sheets },
				context.user,
				await documentOriginOf(context),
			);
			return output("spreadsheet", created, words);
		},
	};
}

/**
 * Builds the conversation tool `create_google_slides`, with which a user has a Google Slides file
 * of title-and-body slides created in their own Drive.
 */
export function createGoogleSlidesTool(
	deps: Deps,
): ConversationTool<CreateGoogleSlidesInput, CreateGoogleFileOutput> {
	return {
		name: "create_google_slides",
		description: [
			"Create a new Google Slides file of slides with a title and a plain-text body each.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				title: TITLE_SCHEMA,
				slides: {
					type: "array",
					minItems: 1,
					items: {
						type: "object",
						properties: {
							title: { type: "string" },
							body: {
								type: "string",
								description: "The slide's body text, one paragraph per line.",
							},
						},
						required: ["title", "body"],
						additionalProperties: false,
					},
				},
			},
			required: ["title", "slides"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = createGoogleFileWords(context.locale);
			const title = requireTitle(input.title, words);
			const slides = parseSlides(input.slides, words);
			const created = await deps.writer.createPresentation(
				{ title, slides },
				context.user,
				await documentOriginOf(context),
			);
			return output("presentation", created, words);
		},
	};
}

function output(
	kind: GoogleFileKind,
	created: CreatedGoogleFile,
	words: Words,
): CreateGoogleFileOutput {
	return {
		reply: words.created(
			kind,
			created.sharedDomain,
			created.title,
			created.url,
		),
		title: created.title,
		url: created.url,
	};
}

function requireTitle(value: unknown, words: Words): string {
	const title = typeof value === "string" ? value.trim() : "";
	if (title === "") {
		throw new ToolError(words.emptyName);
	}
	return title;
}

// The input schema is not enforced by the API, so the model's input is checked again here.
function parseSheets(
	value: unknown,
	words: Words,
): { title: string; rows: string[][] }[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new ToolError(words.noSheets);
	}
	const seen = new Set<string>();
	return value.map((sheet: unknown, index) => {
		const { title, rows } = entry(sheet);
		const name = typeof title === "string" ? title.trim() : "";
		if (name === "") {
			throw new ToolError(words.emptySheetName(index + 1));
		}
		// Sheets compares sheet names without case.
		const key = name.toLowerCase();
		if (seen.has(key)) {
			throw new ToolError(words.duplicateSheet(name));
		}
		seen.add(key);
		if (!Array.isArray(rows)) {
			throw new ToolError(words.rowsNotArray(name));
		}
		return {
			title: name,
			rows: rows.map((row: unknown) =>
				Array.isArray(row) ? row.map(cellText) : [cellText(row)],
			),
		};
	});
}

function entry(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: {};
}

function cellText(value: unknown): string {
	if (value === null || value === undefined) {
		return "";
	}
	if (typeof value === "string") {
		return value;
	}
	return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function parseSlides(
	value: unknown,
	words: Words,
): { title: string; body: string }[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new ToolError(words.noSlides);
	}
	return value.map((slide: unknown, index) => {
		const { title, body } = entry(slide);
		const text = {
			title: typeof title === "string" ? title.trim() : "",
			body: typeof body === "string" ? body.trim() : "",
		};
		if (text.title === "" && text.body === "") {
			throw new ToolError(words.emptySlide(index + 1));
		}
		return text;
	});
}
