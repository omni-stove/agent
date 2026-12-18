import { documentOriginOf } from "../../documents/origin";
import type {
	CreatedGoogleFile,
	GoogleDocAppender,
	GoogleFileWriter,
	GoogleSheetAppender,
} from "../../documents/types";
import type { ConversationTool, ToolContext } from "../../types";
import { ToolError } from "../errors";
import {
	createGoogleFileWords,
	type GoogleFileKind,
	googleDocWords,
	googleSheetWords,
} from "./create-document-messages";

type Words = ReturnType<typeof createGoogleFileWords>;

/**
 * What `google_file` does: `create_doc`, `create_sheet` and `create_slides` make a new Google Docs, Sheets or Slides
 * file, `append_doc` adds to the end of an existing Google Docs file, and `append_sheet` adds rows to an existing
 * Google Sheets file.
 */
export type GoogleFileOperation =
	| "create_doc"
	| "append_doc"
	| "create_sheet"
	| "append_sheet"
	| "create_slides";

const OPERATIONS: readonly GoogleFileOperation[] = [
	"create_doc",
	"append_doc",
	"create_sheet",
	"append_sheet",
	"create_slides",
];

/**
 * The input of `google_file`, as the model sends it. `create_doc` reads `title` and `markdown`; `append_doc` reads
 * `document_url` and `markdown`; `create_sheet` reads `title` and `sheets`; `append_sheet` reads
 * `spreadsheet_url`, `sheet_title` and `rows`; `create_slides` reads `title` and `slides`.
 */
export interface GoogleFileInput {
	operation: GoogleFileOperation;
	/** For the create operations: the name of the file. */
	title?: string;
	/** For `create_doc`, the document's content; for `append_doc`, only what to add. */
	markdown?: string;
	/** For `append_doc`: the link to the Google Docs file to add to. */
	document_url?: string;
	/** For `create_sheet`: the sheets of the file, each with its rows. */
	sheets?: { title: string; rows: string[][] }[];
	/** For `append_sheet`: the link to the Google Sheets file to add rows to. */
	spreadsheet_url?: string;
	/** For `append_sheet`: the name of the sheet to add to; left out for the one the link opens or the only one. */
	sheet_title?: string;
	/** For `append_sheet`: the rows to add, each with its values by the name of their column. */
	rows?: Record<string, string>[];
	/** For `create_slides`: the slides of the file, each with a title and a body. */
	slides?: { title: string; body: string }[];
}

/** What `google_file` returns to the model. */
export interface GoogleFileOutput {
	/** The lines to post to the thread. */
	reply: string;
	/** The name of the file as Google created it. */
	title: string;
	/** The URL that opens the file in the browser. */
	url: string;
}

/**
 * Builds the conversation tool `google_file`, which takes what to do with a Google file as `operation`, with the
 * requester's linked Google account:
 *
 * - `create_doc` creates a Google Docs file in their Drive from Markdown.
 * - `append_doc` adds Markdown at the end of an existing Google Docs file they can edit; nothing in it is changed or
 *   removed.
 * - `create_sheet` creates a Google Sheets file of one or more named sheets of rows; cells are read as if typed.
 * - `append_sheet` adds rows to an existing Google Sheets file they can edit, each value under the column of its name;
 *   nothing in it is changed or removed, and no value is read as a formula. The reply shows the rows added.
 * - `create_slides` creates a Google Slides file of slides with a title and a plain-text body each.
 *
 * What they write starts with one line that says the agent created or added it, who asked and a link to the thread
 * (`documentOriginOf`); `append_sheet` puts only the link, and only in a column made for it, as a line of text would
 * break the table. Register it in the turn's `ToolRegistry`.
 *
 * @throws {ToolError} From `run`, for an unknown operation, or input the operation cannot use: an empty title, link
 *   or content, a sheet or column the file does not have (with those it has), no sheets or slides, a sheet without a name or with the name of another, or a slide with neither a
 *   title nor a body (the model can fix it).
 * @throws {DocumentWriteError} From `run`, when the writer cannot create or add to the file, including when the
 *   user has not granted editing documents or spreadsheets, whose reason asks them to link Google again.
 * @feature google_file
 */
export function googleFileTool(deps: {
	writer: GoogleFileWriter & GoogleDocAppender & GoogleSheetAppender;
}): ConversationTool<GoogleFileInput, GoogleFileOutput> {
	return {
		name: "google_file",
		description: [
			"Create a new Google Docs file from Markdown (`create_doc`), add Markdown to the end of an existing Google Docs file (`append_doc`), create a new Google Sheets file of one or more sheets of rows (`create_sheet`), add rows to an existing Google Sheets file (`append_sheet`), or create a new Google Slides file of slides with a title and a plain-text body each (`create_slides`).",
			"Markdown may have headings, lists, checkboxes, tables, code blocks, quotes, bold, italic, strikethrough and links.",
			"append_doc and append_sheet never change or remove what is in the file; they credit this thread themselves.",
			"create_sheet's cells are read as if typed. append_sheet puts each value under the column of its name: guess the names from what the user says when the columns are not known. When a name does not match, nothing is added and the error lists the actual columns: call again with those if it is clear which is meant, else ask.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: { type: "string", enum: [...OPERATIONS] },
				title: {
					type: "string",
					description:
						"For create_doc / create_sheet / create_slides: the name of the file.",
				},
				markdown: {
					type: "string",
					description:
						"For create_doc: the document's content in Markdown, without the title as a first heading unless wanted. For append_doc: only what to add.",
				},
				document_url: {
					type: "string",
					description:
						"For append_doc: the link to the Google Docs file to add to (https://docs.google.com/document/d/...).",
				},
				sheets: {
					type: "array",
					description: "For create_sheet: the sheets of the file.",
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
				spreadsheet_url: {
					type: "string",
					description:
						"For append_sheet: the link to the Google Sheets file to add rows to, as posted, with its #gid if any (https://docs.google.com/spreadsheets/d/...).",
				},
				sheet_title: {
					type: "string",
					description:
						"For append_sheet: the name of the sheet (tab) to add to, only when the user names one.",
				},
				rows: {
					type: "array",
					description:
						'For append_sheet: the rows to add, each an object from the column\'s header to the value, e.g. {"日付": "2026-12-01", "件数": "3"}. Dates as YYYY-MM-DD, numbers without units or separators. Leave out a column whose value is not known; never make one up.',
					minItems: 1,
					items: { type: "object", additionalProperties: { type: "string" } },
				},
				slides: {
					type: "array",
					description: "For create_slides: the slides of the file, in order.",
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
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "create_doc":
					return createGoogleDoc(deps.writer, input, context);
				case "append_doc":
					return appendGoogleDoc(deps.writer, input, context);
				case "create_sheet":
					return createGoogleSheet(deps.writer, input, context);
				case "append_sheet":
					return appendGoogleSheet(deps.writer, input, context);
				case "create_slides":
					return createGoogleSlides(deps.writer, input, context);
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

async function createGoogleDoc(
	writer: GoogleFileWriter,
	input: GoogleFileInput,
	context: ToolContext,
): Promise<GoogleFileOutput> {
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

async function appendGoogleDoc(
	writer: GoogleDocAppender,
	input: GoogleFileInput,
	context: ToolContext,
): Promise<GoogleFileOutput> {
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

async function createGoogleSheet(
	writer: GoogleFileWriter,
	input: GoogleFileInput,
	context: ToolContext,
): Promise<GoogleFileOutput> {
	const words = createGoogleFileWords(context.locale);
	const title = requireTitle(input.title, words);
	const sheets = parseSheets(input.sheets, words);
	const created = await writer.createSpreadsheet(
		{ title, sheets },
		context.user,
		await documentOriginOf(context),
	);
	return output("spreadsheet", created, words);
}

async function appendGoogleSheet(
	writer: GoogleSheetAppender,
	input: GoogleFileInput,
	context: ToolContext,
): Promise<GoogleFileOutput> {
	const words = googleSheetWords(context.locale);
	const spreadsheetUrl =
		typeof input.spreadsheet_url === "string"
			? input.spreadsheet_url.trim()
			: "";
	if (spreadsheetUrl === "") {
		throw new ToolError(words.emptySpreadsheet);
	}
	const sheetTitle =
		typeof input.sheet_title === "string" ? input.sheet_title.trim() : "";
	const outcome = await writer.appendRows(
		{
			spreadsheetUrl,
			sheetTitle: sheetTitle === "" ? null : sheetTitle,
			rows: parseRows(input.rows, words),
		},
		context.user,
		await documentOriginOf(context),
	);
	if (outcome.kind === "unresolved") {
		throw new ToolError(outcome.reason);
	}
	return {
		reply: words.appended(outcome),
		title: outcome.title,
		url: outcome.url,
	};
}

async function createGoogleSlides(
	writer: GoogleFileWriter,
	input: GoogleFileInput,
	context: ToolContext,
): Promise<GoogleFileOutput> {
	const words = createGoogleFileWords(context.locale);
	const title = requireTitle(input.title, words);
	const slides = parseSlides(input.slides, words);
	const created = await writer.createPresentation(
		{ title, slides },
		context.user,
		await documentOriginOf(context),
	);
	return output("presentation", created, words);
}

function output(
	kind: GoogleFileKind,
	created: CreatedGoogleFile,
	words: Words,
): GoogleFileOutput {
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

function parseRows(
	value: unknown,
	words: ReturnType<typeof googleSheetWords>,
): Record<string, string>[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new ToolError(words.noRows);
	}
	return value.map((row: unknown, index) => {
		const cells = Object.entries(Array.isArray(row) ? {} : entry(row))
			.map(([column, cell]) => [column.trim(), cellText(cell).trim()])
			.filter(([column, cell]) => column !== "" && cell !== "");
		if (cells.length === 0) {
			throw new ToolError(words.emptyRow(index + 1));
		}
		return Object.fromEntries(cells);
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
