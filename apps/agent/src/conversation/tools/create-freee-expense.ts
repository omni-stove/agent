import { type DownloadedFile, ThreadFileError } from "../../chat/files";
import {
	type ExpenseLineTemplate,
	type FreeeAccounting,
	FreeeApiError,
	MAX_LINE_AMOUNT,
} from "../../freee/accounting";
import { type FreeeSession, FreeeSessionError } from "../../freee/credentials";
import type { ChatUser, ConversationTool, ThreadFile } from "../../types";
import { ToolError } from "../errors";
import {
	type ExpenseField,
	freeeExpenseWords,
} from "./create-freee-expense-messages";

type Words = ReturnType<typeof freeeExpenseWords>;

/** The input of `create_freee_expense`, as the model sends it. */
export interface CreateFreeeExpenseInput {
	/** The number of the receipt in the turn's `<files>`, from 1. */
	file_number: number;
	title: string;
	/** `YYYY-MM-DD`, the day of the expense as the receipt shows it. */
	transaction_date: string;
	amount_yen: number;
	/** What was paid for. */
	description: string;
	/** A 経費科目 name, or one of the `candidates` a previous call returned. */
	category?: string;
	/** Who issued the receipt (the shop's name). */
	partner_name?: string;
}

/**
 * What `create_freee_expense` returns to the model.
 *
 * - `created`: the receipt was put in freee's file box and a draft expense application made with it, which the
 *   user checks and submits in freee. `category` is `null` when none was given, left for the user to choose.
 * - `ask_category`: `category` did not name one 経費科目 (`no_match` or `ambiguous`); nothing was sent to freee.
 *   `candidates` are names to send back as `category` once the user has chosen.
 */
export type CreateFreeeExpenseOutput =
	| {
			status: "created";
			company: string;
			application_number: string | null;
			title: string;
			amount_yen: number;
			category: string | null;
	  }
	| {
			status: "ask_category";
			reason: "no_match" | "ambiguous";
			category: string;
			candidates: string[];
	  };

/** Gives the freee session of a linked user; see `D1FreeeCredentials.session`. */
export interface FreeeSessions {
	/**
	 * @returns The session, or `null` when `user` has not linked freee.
	 * @throws {FreeeSessionError} With the reason to tell the user, when freee is not set up, the link was lost or
	 *   freee could not be reached.
	 */
	session(user: ChatUser): Promise<FreeeSession | null>;
}

/** What `create_freee_expense` reaches besides the user registry. */
export interface FreeeExpenseDeps {
	/** Gives the caller's freee session. */
	freee: FreeeSessions;
	/** Calls freee's API with that session. */
	accounting: Pick<
		FreeeAccounting,
		"uploadReceipt" | "expenseLineTemplates" | "createDraftExpense"
	>;
	/** Downloads the receipt from the chat platform. */
	files: ThreadFileDownloader;
}

/**
 * Downloads a file uploaded to the thread from its chat platform; get one with `threadFileDownloader`, and see
 * `SlackFileDownloader.download` or `DiscordFileDownloader.download` for how each platform's works.
 */
export interface ThreadFileDownloader {
	download(file: ThreadFile, options: DownloadOptions): Promise<DownloadedFile>;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_TEXT = 250;
/** freee takes up to 64 MB, but the whole file is held in the Worker's memory on its way. */
const MAX_RECEIPT_BYTES = 20 * 1024 * 1024;
const MAX_CANDIDATES = 20;

/**
 * Builds the conversation tool `create_freee_expense`, with which a user who linked freee
 * (`connect_freee`) turns a receipt they uploaded to the thread into a draft expense application on freee 会計,
 * filed as them to the company they linked. The receipt goes to freee's file box and is attached to the draft;
 * nothing is submitted for approval. The receipt is at most {@link MAX_RECEIPT_BYTES}, and the title and the description
 * at most {@link MAX_TEXT} characters each.
 *
 * @param deps See {@link FreeeExpenseDeps}.
 * @feature create_freee_expense
 */
export function createFreeeExpenseTool(
	deps: FreeeExpenseDeps,
): ConversationTool<CreateFreeeExpenseInput, CreateFreeeExpenseOutput> {
	return {
		name: "create_freee_expense",
		description: [
			"Make a draft expense application (経費申請) on freee from a receipt. When `status` is",
			"`ask_category`, show the user `candidates` and call again with the one chosen.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				file_number: {
					type: "integer",
					minimum: 1,
					description: "The number of the receipt in <files>.",
				},
				title: {
					type: "string",
					maxLength: MAX_TEXT,
					description: "The application's title in Japanese.",
				},
				transaction_date: {
					type: "string",
					description: "The day of the expense, YYYY-MM-DD.",
				},
				amount_yen: {
					type: "integer",
					minimum: 1,
					maximum: MAX_LINE_AMOUNT,
					description: "The amount paid, in yen, tax included.",
				},
				description: {
					type: "string",
					maxLength: MAX_TEXT,
					description: "What was paid for, in Japanese.",
				},
				category: {
					type: "string",
					description: "The 経費科目, only when the user names one.",
				},
				partner_name: {
					type: "string",
					description: "The shop that issued the receipt.",
				},
			},
			required: [
				"file_number",
				"title",
				"transaction_date",
				"amount_yen",
				"description",
			],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = freeeExpenseWords(context.locale);
			const file = requireFile(context.files, input.file_number, words);
			const title = requireText(input.title, "title", words);
			const description = requireText(input.description, "description", words);
			const date = requireDate(input.transaction_date, words);
			const amount = requireAmount(input.amount_yen, words);
			const partner = optionalText(input.partner_name, "partner", words);
			const wanted = optionalText(input.category, "category", words);

			const session = await sessionOf(deps.freee, context.user, words);
			let template: ExpenseLineTemplate | null = null;
			if (wanted !== null) {
				const templates = await call(
					() =>
						deps.accounting.expenseLineTemplates(
							session.accessToken,
							session.companyId,
						),
					words,
				);
				const resolved = resolveCategory(templates, wanted);
				if (resolved.kind !== "found") {
					return {
						status: "ask_category",
						reason: resolved.kind,
						category: wanted,
						candidates: resolved.candidates,
					};
				}
				template = resolved.template;
			}

			const receipt = await download(deps.files, file, words);
			const uploaded = await call(
				() =>
					deps.accounting.uploadReceipt(session.accessToken, {
						companyId: session.companyId,
						file: receipt,
						description,
						issueDate: date,
						amount,
						partnerName: partner,
					}),
				words,
			);
			let created: Awaited<ReturnType<FreeeAccounting["createDraftExpense"]>>;
			try {
				created = await call(
					() =>
						deps.accounting.createDraftExpense(session.accessToken, {
							companyId: session.companyId,
							title,
							description: null,
							transactionDate: date,
							receiptId: uploaded.id,
							lines: [
								{ templateId: template?.id ?? null, description, amount },
							],
						}),
					words,
				);
			} catch (error) {
				if (!(error instanceof ToolError)) {
					throw error;
				}
				// Even a mistake the model could fix is left to the user, since calling again uploads the receipt again.
				throw new ToolError(words.receiptLeft(error.message), { final: true });
			}
			return {
				status: "created",
				company: session.companyName,
				application_number: created.applicationNumber,
				title,
				amount_yen: amount,
				category: template?.name ?? null,
			};
		},
	};
}

/** What the receipt download is limited to. */
type DownloadOptions = {
	maxBytes: number;
	accept: (mimeType: string) => boolean;
};

async function sessionOf(
	freee: FreeeSessions,
	user: ChatUser,
	words: Words,
): Promise<FreeeSession> {
	let session: FreeeSession | null;
	try {
		session = await freee.session(user);
	} catch (error) {
		if (error instanceof FreeeSessionError) {
			throw new ToolError(error.message, { final: true });
		}
		throw error;
	}
	if (session === null) {
		throw new ToolError(words.notLinked, { final: true });
	}
	return session;
}

async function download(
	files: ThreadFileDownloader,
	file: ThreadFile,
	words: Words,
): Promise<DownloadedFile> {
	try {
		return await files.download(file, {
			maxBytes: MAX_RECEIPT_BYTES,
			accept: (mimeType) =>
				mimeType.startsWith("image/") || mimeType === "application/pdf",
		});
	} catch (error) {
		if (!(error instanceof ThreadFileError)) {
			throw error;
		}
		if (error.kind === "unsupported_type") {
			throw new ToolError(words.notImageOrPdf(file.name), { final: true });
		}
		if (error.kind === "too_large") {
			throw new ToolError(
				words.tooLarge(file.name, MAX_RECEIPT_BYTES / 1024 / 1024),
				{ final: true },
			);
		}
		throw new ToolError(error.message, { final: true });
	}
}

/** Runs a freee call, turning its failure into what the user can do about it. */
async function call<T>(run: () => Promise<T>, words: Words): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (!(error instanceof FreeeApiError)) {
			throw error;
		}
		switch (error.kind) {
			case "unauthorized":
				throw new ToolError(words.unauthorized, { final: true });
			case "forbidden":
				throw new ToolError(words.forbidden(error.messages), { final: true });
			case "bad_request":
				throw new ToolError(words.badRequest(error.messages));
			case "rate_limited":
				throw new ToolError(words.rateLimited, { final: true });
			case "unavailable":
			case "unreachable":
			case "invalid_response":
				console.error("calling freee failed", error);
				throw new ToolError(words.unavailable, { final: true });
		}
	}
}

type CategoryResolution =
	| { kind: "found"; template: ExpenseLineTemplate }
	| { kind: "no_match" | "ambiguous"; candidates: string[] };

/**
 * Finds the one 経費科目 `wanted` names: by its whole name first, then by a part of it; the first way that
 * matches anything decides.
 */
export function resolveCategory(
	templates: ExpenseLineTemplate[],
	wanted: string,
): CategoryResolution {
	const term = normalize(wanted);
	for (const matches of [
		(name: string) => name === term,
		(name: string) => name.includes(term) || term.includes(name),
	]) {
		const found = templates.filter((template) =>
			matches(normalize(template.name)),
		);
		if (found.length === 1) {
			return { kind: "found", template: found[0] };
		}
		if (found.length > 1) {
			return {
				kind: "ambiguous",
				candidates: found.slice(0, MAX_CANDIDATES).map((t) => t.name),
			};
		}
	}
	return {
		kind: "no_match",
		candidates: templates.slice(0, MAX_CANDIDATES).map((t) => t.name),
	};
}

function normalize(text: string): string {
	return text.normalize("NFKC").trim().toLowerCase();
}

function requireFile(
	files: readonly ThreadFile[],
	number: unknown,
	words: Words,
): ThreadFile {
	if (files.length === 0) {
		throw new ToolError(words.noReceipt, { final: true });
	}
	if (
		typeof number !== "number" ||
		!Number.isInteger(number) ||
		number < 1 ||
		number > files.length
	) {
		throw new ToolError(words.fileNumber(files.length));
	}
	return files[number - 1];
}

function requireText(
	value: unknown,
	field: ExpenseField,
	words: Words,
): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (text === "") {
		throw new ToolError(words.required(field));
	}
	if (text.length > MAX_TEXT) {
		throw new ToolError(words.tooLong(field, MAX_TEXT));
	}
	return text;
}

function optionalText(
	value: unknown,
	field: ExpenseField,
	words: Words,
): string | null {
	if (value === undefined || value === null) {
		return null;
	}
	const text = typeof value === "string" ? value.trim() : "";
	if (text === "") {
		return null;
	}
	if (text.length > MAX_TEXT) {
		throw new ToolError(words.tooLong(field, MAX_TEXT));
	}
	return text;
}

function requireDate(value: unknown, words: Words): string {
	const text = typeof value === "string" ? value.trim() : "";
	const match = DATE.exec(text);
	if (match === null) {
		throw new ToolError(words.badDate(JSON.stringify(value)));
	}
	const [, year, month, day] = match.map(Number);
	const parsed = new Date(Date.UTC(year, month - 1, day));
	if (
		parsed.getUTCFullYear() !== year ||
		parsed.getUTCMonth() !== month - 1 ||
		parsed.getUTCDate() !== day
	) {
		throw new ToolError(words.noSuchDate(text));
	}
	return text;
}

function requireAmount(value: unknown, words: Words): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 1 ||
		value > MAX_LINE_AMOUNT
	) {
		throw new ToolError(words.badAmount);
	}
	return value;
}
