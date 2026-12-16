import { referenceWords } from "../../references/messages";
import {
	MAX_READABLE_LENGTH,
	readableReference,
} from "../../references/readable";
import type {
	ReferenceLedger,
	ReferenceReader,
	ReferenceSnapshot,
} from "../../references/types";
import type {
	ConversationTool,
	RepoName,
	ToolBlocksOutput,
	ToolContext,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { attachmentSnapshot } from "../attachments";
import { ToolError } from "../errors";
import type { ThreadFileDownloader } from "./create-freee-expense";
import { requestWords } from "./request-messages";

/** The input of `fetch_reference`, as the model sends it. */
export interface FetchReferenceInput {
	/** A link to read; omitted when `file` is given. */
	url?: string;
	/** The number (from 1) of one of the turn's files; omitted when `url` is given. Refused without a parent issue. */
	file?: number;
}

/** What `fetch_reference` returns to the model when it adds a material to the parent issue. */
export interface FetchReferenceOutput {
	/** The line to post to the thread. */
	reply: string;
	title: string;
	/** `true` when the URL was already a material of the issue and was read again. */
	refreshed: boolean;
}

/** What `fetch_reference` returns without a parent issue for a material read as text. */
export interface FetchReferenceText {
	title: string;
	url: string;
	/** The material as Markdown, the cell values of a spreadsheet, or the text of a file. */
	content: string;
	/** `true` when `content` stops before the end of the material. */
	truncated: boolean;
	/** Why `content` stops short, in the thread's language; present only when `truncated`. */
	note?: string;
}

/**
 * What `fetch_reference` returns without a parent issue for a PDF (Google Slides, a PDF on Drive) or an image
 * (a Figma frame): the title and URL, then the file as a block the model reads itself.
 */
export interface FetchReferenceBlocks extends ToolBlocksOutput {
	title: string;
	url: string;
}

/** What `fetch_reference` returns without a parent issue. */
export type FetchReferenceReadOutput =
	| FetchReferenceText
	| FetchReferenceBlocks;

/** What `fetch_reference` is built from, apart from the parent issue. */
export interface FetchReferenceDeps {
	reader: ReferenceReader;
	ledger: ReferenceLedger;
	files: ThreadFileDownloader;
	users: UserRegistry;
}

const INPUT_SCHEMA_WITH_FILE: ConversationTool["inputSchema"] = {
	type: "object",
	properties: {
		url: {
			type: "string",
			description: "The link to the material. Omit when passing file.",
		},
		file: {
			type: "integer",
			description:
				"The number in <files> of the attached file to add. Omit when passing url.",
		},
	},
	required: [],
	additionalProperties: false,
};

const INPUT_SCHEMA_URL_ONLY: ConversationTool["inputSchema"] = {
	type: "object",
	properties: {
		url: {
			type: "string",
			description: "The link to the material.",
		},
	},
	required: ["url"],
	additionalProperties: false,
};

/**
 * Builds the conversation tool `fetch_reference`, which reads a material from a link with the caller's
 * permissions.
 *
 * With `issue`, the request's parent issue, it also takes one of the turn's attached files, and adds the
 * material's original to the issue, for the planner to read the next time it plans; reading a link already added
 * reads it again and replaces the original (「読み直して」). Offer it so while the thread's request is being planned
 * or waits for answers; materials given with the request itself go through `propose_plan`'s `reference_urls`.
 *
 * With `issue` `null`, in a thread with no such request, it stores nothing and returns the material for the model
 * to answer from (「この資料を読んで要約して」): as text (see {@link readableReference}, cut when long), or a PDF or
 * an image as a block. The caller need not be registered, as nothing is done on GitHub. Attached files are
 * refused with the reason, handed back to the model.
 *
 * @example
 *   fetchReferenceTool({ reader, ledger, files, users, issue: parent });
 *   fetchReferenceTool({ reader, ledger, files, users, issue: null });
 * @feature fetch_reference
 */
export function fetchReferenceTool(
	deps: FetchReferenceDeps & {
		issue: { repo: RepoName; issueNumber: number };
	},
): ConversationTool<FetchReferenceInput, FetchReferenceOutput>;
export function fetchReferenceTool(
	deps: FetchReferenceDeps & { issue: null },
): ConversationTool<FetchReferenceInput, FetchReferenceReadOutput>;
export function fetchReferenceTool(
	deps: FetchReferenceDeps & {
		issue: { repo: RepoName; issueNumber: number } | null;
	},
): ConversationTool<
	FetchReferenceInput,
	FetchReferenceOutput | FetchReferenceReadOutput
> {
	const { issue } = deps;
	if (issue === null) {
		return {
			name: "fetch_reference",
			description: [
				"Read a material from a link (Notion, Google Docs/Sheets/Slides/Drive, Figma, Sentry, Slack) with the caller's permissions, to answer from it.",
				"Nothing is stored; the content is returned to you.",
			].join(" "),
			inputSchema: INPUT_SCHEMA_URL_ONLY,
			readOnly: true,
			async run(input, context) {
				const { url, file } = parseInput(input, context);
				if (file !== undefined) {
					throw new ToolError(
						referenceWords(context.locale).readable.fileNeedsRequest,
					);
				}
				return readForModel(await deps.reader.read(url, context.user), context);
			},
		};
	}
	return {
		name: "fetch_reference",
		description: [
			"Add a material, a link or a file in <files>, to the thread's request, or read one again.",
		].join(" "),
		inputSchema: INPUT_SCHEMA_WITH_FILE,
		async run(input, context) {
			const { url, file } = parseInput(input, context);
			const words = requestWords(context.locale);
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			const snapshot =
				file === undefined
					? await deps.reader.read(url, context.user)
					: await attachmentSnapshot(
							deps.files,
							context.files,
							file,
							context.locale,
						);
			const stored = await deps.ledger.add(issue, snapshot);
			return {
				reply: words.referenceAdded(stored.title, stored.refreshed),
				title: stored.title,
				refreshed: stored.refreshed,
			};
		},
	};
}

/** @throws {ToolError} When neither a link nor a file is given. */
function parseInput(
	input: FetchReferenceInput,
	context: ToolContext,
): { url: string; file: number | undefined } {
	const url = typeof input.url === "string" ? input.url.trim() : "";
	const file = Number.isInteger(input.file) ? input.file : undefined;
	if (url === "" && file === undefined) {
		throw new ToolError(requestWords(context.locale).emptyReferenceLink);
	}
	return { url, file };
}

function readForModel(
	snapshot: ReferenceSnapshot,
	context: ToolContext,
): FetchReferenceReadOutput {
	const { title, url } = snapshot;
	const readable = readableReference(snapshot, context.locale);
	if (readable.kind === "text") {
		return {
			title,
			url,
			content: readable.text,
			truncated: readable.truncated,
			...(readable.truncated
				? {
						note:
							// The cut backs off one unit when it would split a surrogate pair.
							readable.text.length >= MAX_READABLE_LENGTH - 1
								? referenceWords(context.locale).readable.truncated(
										readable.text.length,
									)
								: referenceWords(context.locale).readable.truncatedBySource,
					}
				: {}),
		};
	}
	const data = Buffer.from(readable.data).toString("base64");
	return {
		title,
		url,
		resultBlocks: [
			{ type: "text", text: JSON.stringify({ title, url }) },
			readable.kind === "pdf"
				? {
						type: "document",
						title,
						source: { type: "base64", media_type: "application/pdf", data },
					}
				: {
						type: "image",
						source: { type: "base64", media_type: readable.mediaType, data },
					},
		],
	};
}
