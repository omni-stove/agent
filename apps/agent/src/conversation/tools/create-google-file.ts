import type { CreatedDocument, GoogleFileWriter } from "../../documents/types";
import type { ConversationTool, ToolContext, UserRegistry } from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";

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
	users: UserRegistry;
}

const COMMON_DESCRIPTION = [
	"The file is created with the Google account the user who wrote the last post linked, at the top of their",
	"My Drive, and is shared with no one. Write its content only from what was written in the thread's posts;",
	"do not invent facts. Existing files cannot be edited: this always creates a new file. If the user has not",
	"linked Google, the error says to ask 「Google と連携して」. After it succeeds, post `reply` as it is.",
].join(" ");

const TITLE_SCHEMA = {
	type: "string",
	description: "The name of the file.",
} as const;

/**
 * Builds the conversation tool `create_google_doc`, with which a registered user has a Google Docs file
 * written from Markdown in their own Drive.
 */
export function createGoogleDocTool(
	deps: Deps,
): ConversationTool<CreateGoogleDocInput, CreateGoogleFileOutput> {
	return {
		name: "create_google_doc",
		description: [
			"Create a new Google Docs file from Markdown (headings, lists, checkboxes, tables, code blocks, quotes,",
			"bold, italic, strikethrough and links) when the user asks for a Google document.",
			COMMON_DESCRIPTION,
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				title: TITLE_SCHEMA,
				markdown: {
					type: "string",
					description:
						"The document's content in Markdown, without the title as a first heading unless wanted.",
				},
			},
			required: ["title", "markdown"],
			additionalProperties: false,
		},
		async run(input, context) {
			const title = requireTitle(input.title);
			const markdown =
				typeof input.markdown === "string" ? input.markdown : "";
			if (markdown.trim() === "") {
				throw new ToolError("ドキュメントの中身が空です");
			}
			await requireRegistered(deps, context);
			const created = await deps.writer.createDocument(
				{ title, markdown },
				context.user,
			);
			return output("ドキュメント", created);
		},
	};
}

/**
 * Builds the conversation tool `create_google_sheet`, with which a registered user has a Google Sheets file
 * with the given sheets and rows created in their own Drive.
 */
export function createGoogleSheetTool(
	deps: Deps,
): ConversationTool<CreateGoogleSheetInput, CreateGoogleFileOutput> {
	return {
		name: "create_google_sheet",
		description: [
			"Create a new Google Sheets file with one or more sheets of rows when the user asks for a spreadsheet.",
			"Cells are read as if typed, so numbers, dates and formulas starting with `=` work.",
			COMMON_DESCRIPTION,
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				title: TITLE_SCHEMA,
				sheets: {
					type: "array",
					description: "The sheets, in order.",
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
								description:
									"The rows from the top-left cell, the first usually being the header.",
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
			const title = requireTitle(input.title);
			const sheets = parseSheets(input.sheets);
			await requireRegistered(deps, context);
			const created = await deps.writer.createSpreadsheet(
				{ title, sheets },
				context.user,
			);
			return output("スプレッドシート", created);
		},
	};
}

/**
 * Builds the conversation tool `create_google_slides`, with which a registered user has a Google Slides file
 * of title-and-body slides created in their own Drive.
 */
export function createGoogleSlidesTool(
	deps: Deps,
): ConversationTool<CreateGoogleSlidesInput, CreateGoogleFileOutput> {
	return {
		name: "create_google_slides",
		description: [
			"Create a new Google Slides file of slides with a title and a body text each when the user asks for",
			"slides or a presentation. The body is plain text, one paragraph per line; Markdown is not rendered.",
			COMMON_DESCRIPTION,
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				title: TITLE_SCHEMA,
				slides: {
					type: "array",
					description: "The slides, in order.",
					minItems: 1,
					items: {
						type: "object",
						properties: {
							title: { type: "string", description: "The slide's title." },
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
			const title = requireTitle(input.title);
			const slides = parseSlides(input.slides);
			await requireRegistered(deps, context);
			const created = await deps.writer.createPresentation(
				{ title, slides },
				context.user,
			);
			return output("スライド", created);
		},
	};
}

function output(
	kind: string,
	created: CreatedDocument,
): CreateGoogleFileOutput {
	return {
		reply: `Google ${kind}を作りました（あなたのドライブにあり、まだ誰にも共有していません）: ${created.title}\n${created.url}`,
		title: created.title,
		url: created.url,
	};
}

async function requireRegistered(
	deps: Deps,
	context: ToolContext,
): Promise<void> {
	const actor = await checkRegistered(deps.users, context.user);
	if (!actor.ok) {
		throw new ToolError(actor.reason);
	}
}

function requireTitle(value: unknown): string {
	const title = typeof value === "string" ? value.trim() : "";
	if (title === "") {
		throw new ToolError("ファイルの名前が空です");
	}
	return title;
}

// The input schema is not enforced by the API, so the model's input is checked again here.
function parseSheets(value: unknown): { title: string; rows: string[][] }[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new ToolError("スプレッドシートのシートが 1 つもありません");
	}
	const seen = new Set<string>();
	return value.map((sheet: unknown, index) => {
		const { title, rows } = entry(sheet);
		const name = typeof title === "string" ? title.trim() : "";
		if (name === "") {
			throw new ToolError(`${index + 1} 枚目のシートの名前が空です`);
		}
		// Sheets compares sheet names without case.
		const key = name.toLowerCase();
		if (seen.has(key)) {
			throw new ToolError(
				`シートの名前「${name}」が重なっています。シートごとに別の名前にしてください`,
			);
		}
		seen.add(key);
		if (!Array.isArray(rows)) {
			throw new ToolError(`シート「${name}」の行が配列ではありません`);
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

function parseSlides(value: unknown): { title: string; body: string }[] {
	if (!Array.isArray(value) || value.length === 0) {
		throw new ToolError("スライドが 1 枚もありません");
	}
	return value.map((slide: unknown, index) => {
		const { title, body } = entry(slide);
		const text = {
			title: typeof title === "string" ? title.trim() : "",
			body: typeof body === "string" ? body.trim() : "",
		};
		if (text.title === "" && text.body === "") {
			throw new ToolError(
				`${index + 1} 枚目のスライドにタイトルも本文もありません`,
			);
		}
		return text;
	});
}
