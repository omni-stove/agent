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

/**
 * What `reference` does. `read` reads a link for the model alone; `add` adds a material to the thread's request's
 * parent issue, or reads one already added again; `remove` takes one off it.
 */
export type ReferenceOperation = "read" | "add" | "remove";

const ISSUE_OPERATIONS: readonly ReferenceOperation[] = ["add", "remove"];
const READ_OPERATIONS: readonly ReferenceOperation[] = ["read"];

/**
 * The input of `reference`, as the model sends it. `read` reads `url`; `add` reads `url` or `file`; `remove` reads
 * `url`.
 */
export interface ReferenceInput {
	operation: ReferenceOperation;
	/** A link to read, add or remove; omitted for `add` when `file` is given. */
	url?: string;
	/** For `add`: the number (from 1) of one of the turn's files; omitted when `url` is given. */
	file?: number;
}

/** What `reference` returns to the model when `add` adds a material to the parent issue. */
export interface ReferenceAddOutput {
	/** The line to post to the thread. */
	reply: string;
	title: string;
	/** `true` when the URL was already a material of the issue and was read again. */
	refreshed: boolean;
}

/** What `reference` returns to the model when `remove` takes a material off the parent issue. */
export interface ReferenceRemoveOutput {
	/** The lines to post to the thread. */
	reply: string;
	title: string;
	url: string;
}

/** What `read` returns for a material read as text. */
export interface ReferenceText {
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
 * What `read` returns for a PDF (Google Slides, a PDF on Drive) or an image (a Figma frame): the title and URL, then
 * the file as a block the model reads itself.
 */
export interface ReferenceBlocks extends ToolBlocksOutput {
	title: string;
	url: string;
}

/** What `read` returns. */
export type ReferenceReadOutput = ReferenceText | ReferenceBlocks;

/** What `reference` returns: the output of its operation. */
export type ReferenceOutput =
	| ReferenceAddOutput
	| ReferenceRemoveOutput
	| ReferenceReadOutput;

/** What {@link referenceTool} needs. */
export interface ReferenceToolDeps {
	reader: ReferenceReader;
	ledger: ReferenceLedger;
	files: ThreadFileDownloader;
	users: UserRegistry;
	/**
	 * The thread's request's parent issue, while it is being planned or waits for answers and the caller is
	 * registered, which offers `add` and `remove`; or else the reason, in the thread's language, why the caller cannot
	 * add or remove materials now (not registered, no request, filed, cancelled, the issue still being created), which
	 * offers `read` alone.
	 */
	issue: { repo: RepoName; issueNumber: number } | string;
}

/**
 * Builds the conversation tool `reference`, which takes what to do with a material from a link (Notion, Google
 * Docs/Sheets/Slides/Drive, Figma, Sentry, Slack) as `operation`:
 *
 * - `read` reads it with the caller's permissions and returns it for the model to answer from
 *   (「この資料を読んで要約して」): as text (see {@link readableReference}, cut when long), or a PDF or an image as a
 *   block. Nothing is stored and nothing is done on GitHub, so anyone may.
 * - `add` reads a link, or one of the turn's attached files (`file`), with the caller's permissions and adds the
 *   material's original to the request's parent issue, for the planner to read the next time it plans; adding a
 *   link already added reads it again and replaces the original (「読み直して」). Only a registered user may.
 * - `remove` takes a material off the parent issue, with its original, so the planner does not read it the next
 *   time it plans. It does not plan again: the material stops counting from the next planner run, whatever starts
 *   it. Only a registered user may.
 *
 * Materials given with the request itself go through `propose_plan`'s `reference_urls` instead.
 *
 * The input schema follows `deps.issue`: with the parent issue, `operation` offers `add` and `remove`, and not
 * `read`; with a reason, it offers `read` alone, `file` is not shown, and the tool is marked read-only. Register it in
 * the turn's `ToolRegistry` for anyone; `add` and `remove` refuse an unregistered caller themselves.
 *
 * @returns A tool whose output is that of its operation.
 * @throws {ToolError} From `run`: for `add` or `remove` while `deps.issue` is a reason, with that reason (final); for any
 *   other operation not offered; when the link (and for `add` the file) is missing; when the caller of `add` or
 *   `remove` is not registered (final); when the file number is not one of the turn's files; or when `remove` finds
 *   no material of the issue with that URL.
 * @example
 *   referenceTool({ reader, ledger, files, users, issue: parent });
 *   referenceTool({ reader, ledger, files, users, issue: words.noRequest });
 * @feature reference
 */
export function referenceTool(
	deps: ReferenceToolDeps,
): ConversationTool<ReferenceInput, ReferenceOutput> {
	const { issue } = deps;
	const blocked = typeof issue === "string" ? issue : null;
	const operations = blocked === null ? ISSUE_OPERATIONS : READ_OPERATIONS;
	return {
		name: "reference",
		description: (blocked === null
			? [
					"add adds a material, a link or a file in <files>, to the thread's request, or reads one already added again.",
					"remove takes a material off the thread's request by its link.",
					"Post `reply` as the result.",
				]
			: [
					"read reads a material from a link (Notion, Google Docs/Sheets/Slides/Drive, Figma, Sentry, Slack) with the caller's permissions, to answer from it.",
					"Nothing is stored; the content is returned to you.",
				]
		).join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...operations],
					description:
						blocked === null
							? "add: add or read again a material of the request; remove: take one off it."
							: "read: read a material for you to answer from.",
				},
				url: {
					type: "string",
					description:
						blocked === null
							? "The link to the material. For add, omit when passing file."
							: "The link to the material.",
				},
				...(blocked === null
					? {
							file: {
								type: "integer",
								description:
									"For add: the number in <files> of the attached file to add. Omit when passing url.",
							},
						}
					: {}),
			},
			required: blocked === null ? ["operation"] : ["operation", "url"],
			additionalProperties: false,
		},
		...(blocked === null ? {} : { readOnly: true as const }),
		async run(input, context) {
			const operation = (["read", "add", "remove"] as const).find(
				(value) => value === input.operation,
			);
			if (blocked !== null && (operation === "add" || operation === "remove")) {
				// Posted as it is, as the stand-in of a held-back tool would, so the thread hears the reason from code.
				throw new ToolError(blocked, { final: true });
			}
			if (operation === undefined || !operations.includes(operation)) {
				throw new ToolError(
					requestWords(context.locale).unknownReferenceOperation(
						String(JSON.stringify(input.operation)),
						operations,
					),
				);
			}
			if (typeof issue === "string") {
				const { url, file } = parseInput(input, context);
				if (file !== undefined) {
					throw new ToolError(
						referenceWords(context.locale).readable.fileNeedsRequest,
					);
				}
				return readForModel(await deps.reader.read(url, context.user), context);
			}
			return operation === "add"
				? addMaterial(deps, issue, input, context)
				: removeMaterial(deps, issue, input, context);
		},
	};
}

/** @throws {ToolError} When the caller is not registered, as the final answer. */
async function checkCaller(
	users: UserRegistry,
	context: ToolContext,
): Promise<void> {
	const actor = await checkRegistered(users, context.user, context.locale);
	if (!actor.ok) {
		throw new ToolError(actor.reason, { final: true });
	}
}

async function addMaterial(
	deps: ReferenceToolDeps,
	issue: { repo: RepoName; issueNumber: number },
	input: ReferenceInput,
	context: ToolContext,
): Promise<ReferenceAddOutput> {
	const { url, file } = parseInput(input, context);
	await checkCaller(deps.users, context);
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
		reply: requestWords(context.locale).referenceAdded(
			stored.title,
			stored.refreshed,
		),
		title: stored.title,
		refreshed: stored.refreshed,
	};
}

async function removeMaterial(
	deps: ReferenceToolDeps,
	issue: { repo: RepoName; issueNumber: number },
	input: ReferenceInput,
	context: ToolContext,
): Promise<ReferenceRemoveOutput> {
	const words = requestWords(context.locale);
	const url = typeof input.url === "string" ? input.url.trim() : "";
	if (url === "") {
		throw new ToolError(words.emptyRemovedLink);
	}
	await checkCaller(deps.users, context);
	const removed = await deps.ledger.remove(issue, url);
	if (removed === null) {
		throw new ToolError(words.referenceNotRegistered(url));
	}
	return {
		reply: words.referenceRemoved(removed.title),
		title: removed.title,
		url: removed.url,
	};
}

/** @throws {ToolError} When neither a link nor a file is given. */
function parseInput(
	input: ReferenceInput,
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
): ReferenceReadOutput {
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
