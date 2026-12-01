import { type DownloadedFile, ThreadFileError } from "../../chat/files";
import {
	type ExpenseLineTemplate,
	type FreeeAccounting,
	FreeeApiError,
	MAX_LINE_AMOUNT,
} from "../../freee/accounting";
import { type FreeeSession, FreeeSessionError } from "../../freee/credentials";
import type {
	ChatUser,
	ConversationTool,
	ThreadFile,
	UserRegistry,
} from "../../types";
import { ToolError } from "../errors";
import { requireRegistered } from "./booking-input";

/** The input of `create_freee_expense`, as the model sends it. */
export interface CreateFreeeExpenseInput {
	/** The number of the receipt in the turn's `<files>`, from 1. */
	file_number: number;
	title: string;
	/** `YYYY-MM-DD`, the day of the expense as the receipt shows it. */
	transaction_date: string;
	amount_yen: number;
	/** What was paid for, e.g. 「取引先との会食 4名」. */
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

/** Downloads a file uploaded to the thread; see `SlackFileDownloader.download`. */
export interface ThreadFileDownloader {
	download(file: ThreadFile, options: DownloadOptions): Promise<DownloadedFile>;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_TEXT = 250;
/** freee takes up to 64 MB, but the whole file is held in the Worker's memory on its way. */
const MAX_RECEIPT_BYTES = 20 * 1024 * 1024;
const MAX_CANDIDATES = 20;
const NOT_LINKED =
	"freee と連携していないため、経費を申請できません。先に「freee と連携して」と頼んでください";

/**
 * Builds the conversation tool `create_freee_expense`, with which a registered user who linked freee
 * (`connect_freee`) turns a receipt they uploaded to the thread into a draft expense application on freee 会計,
 * filed as them to the company they linked. The receipt goes to freee's file box and is attached to the draft;
 * nothing is submitted for approval.
 *
 * @param deps See {@link FreeeExpenseDeps}.
 */
export function createFreeeExpenseTool(
	deps: FreeeExpenseDeps & { users: UserRegistry },
): ConversationTool<CreateFreeeExpenseInput, CreateFreeeExpenseOutput> {
	return {
		name: "create_freee_expense",
		description: [
			"Make a draft expense application (経費申請) on freee from a receipt the user uploaded with their posts, as",
			"the user, to the company they linked. It does not submit it: the user checks the draft in freee and",
			"applies there. Call it when the user asks to put a receipt into expenses (「この領収書を経費にして」).",
			"Pick the receipt by its number in <files>; if there is no file, ask the user to post the receipt with",
			"the request. Take the date, the amount and the shop from what the user wrote; when the user did not say",
			"the amount or the date, ask instead of guessing, since you cannot see the file. Give `category` only when",
			"the user names a 経費科目; otherwise omit it and the user chooses it in freee. If `status` is",
			"`ask_category`, show the user `candidates` and call again with the chosen one.",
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
					description:
						"The application's title in Japanese, e.g. 「12/24 取引先との会食」.",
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
					description:
						"What was paid for, in Japanese, e.g. 「取引先との会食 4名」.",
				},
				category: {
					type: "string",
					description:
						"The 経費科目 the user named (e.g. 会議費, 接待交際費), or one of the `candidates` a previous call returned.",
				},
				partner_name: {
					type: "string",
					description: "Who issued the receipt (the shop's name).",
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
			await requireRegistered(deps.users, context.user);
			const file = requireFile(context.files, input.file_number);
			const title = requireText(input.title, "件名");
			const description = requireText(input.description, "内容");
			const date = requireDate(input.transaction_date);
			const amount = requireAmount(input.amount_yen);
			const partner = optionalText(input.partner_name, "支払先");
			const wanted = optionalText(input.category, "経費科目");

			const session = await sessionOf(deps.freee, context.user);
			let template: ExpenseLineTemplate | null = null;
			if (wanted !== null) {
				const templates = await call(() =>
					deps.accounting.expenseLineTemplates(
						session.accessToken,
						session.companyId,
					),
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

			const receipt = await download(deps.files, file);
			const uploaded = await call(() =>
				deps.accounting.uploadReceipt(session.accessToken, {
					companyId: session.companyId,
					file: receipt,
					description,
					issueDate: date,
					amount,
					partnerName: partner,
				}),
			);
			let created: Awaited<ReturnType<FreeeAccounting["createDraftExpense"]>>;
			try {
				created = await call(() =>
					deps.accounting.createDraftExpense(session.accessToken, {
						companyId: session.companyId,
						title,
						description: null,
						transactionDate: date,
						receiptId: uploaded.id,
						lines: [{ templateId: template?.id ?? null, description, amount }],
					}),
				);
			} catch (error) {
				if (!(error instanceof ToolError)) {
					throw error;
				}
				throw new ToolError(
					`${error.message}（領収書は freee のファイルボックスに上がっています。やり直すと同じ領収書がもう1つ上がります）`,
				);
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
): Promise<FreeeSession> {
	let session: FreeeSession | null;
	try {
		session = await freee.session(user);
	} catch (error) {
		if (error instanceof FreeeSessionError) {
			throw new ToolError(error.message);
		}
		throw error;
	}
	if (session === null) {
		throw new ToolError(NOT_LINKED);
	}
	return session;
}

async function download(
	files: ThreadFileDownloader,
	file: ThreadFile,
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
			throw new ToolError(
				`「${file.name}」は画像でも PDF でもないため、領収書として上げられません`,
			);
		}
		if (error.kind === "too_large") {
			throw new ToolError(
				`「${file.name}」は ${MAX_RECEIPT_BYTES / 1024 / 1024} MB を超えるため上げられません。小さくして上げ直してください`,
			);
		}
		throw new ToolError(error.message);
	}
}

/** Runs a freee call, turning its failure into what the user can do about it. */
async function call<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		if (!(error instanceof FreeeApiError)) {
			throw error;
		}
		const said =
			error.messages.length === 0 ? "" : `（${error.messages.join(" / ")}）`;
		switch (error.kind) {
			case "unauthorized":
				throw new ToolError(
					"freee が連携を受け付けませんでした。もう一度「freee と連携して」と頼んでください",
				);
			case "forbidden":
				throw new ToolError(
					`freee がこの操作を断りました${said}。事業所のプランで経費精算が使えるか、あなたに経費申請の権限があるかを freee の管理者に確かめてください`,
				);
			case "bad_request":
				throw new ToolError(
					`freee が内容を受け付けませんでした${said}。日付・金額・経費科目を見直してください`,
				);
			case "rate_limited":
				throw new ToolError(
					"freee への問い合わせが短い間に重なったため、freee に止められました。しばらくおいてからやり直してください",
				);
			case "unavailable":
			case "unreachable":
			case "invalid_response":
				console.error("calling freee failed", error);
				throw new ToolError(
					"freee から答えが得られませんでした。しばらくしてからやり直してください",
				);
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
): ThreadFile {
	if (files.length === 0) {
		throw new ToolError(
			"領収書のファイルが見当たりません。領収書の写真か PDF を、頼む投稿に添えて上げてください",
		);
	}
	if (
		typeof number !== "number" ||
		!Number.isInteger(number) ||
		number < 1 ||
		number > files.length
	) {
		throw new ToolError(
			`ファイルの番号は 1 から ${files.length} で指定してください`,
		);
	}
	return files[number - 1];
}

function requireText(value: unknown, label: string): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (text === "") {
		throw new ToolError(`${label}を指定してください`);
	}
	if (text.length > MAX_TEXT) {
		throw new ToolError(`${label}は ${MAX_TEXT} 文字以内にしてください`);
	}
	return text;
}

function optionalText(value: unknown, label: string): string | null {
	if (value === undefined || value === null) {
		return null;
	}
	const text = typeof value === "string" ? value.trim() : "";
	if (text === "") {
		return null;
	}
	if (text.length > MAX_TEXT) {
		throw new ToolError(`${label}は ${MAX_TEXT} 文字以内にしてください`);
	}
	return text;
}

function requireDate(value: unknown): string {
	const text = typeof value === "string" ? value.trim() : "";
	const match = DATE.exec(text);
	if (match === null) {
		throw new ToolError(
			`日付は YYYY-MM-DD で指定してください: ${JSON.stringify(value)}`,
		);
	}
	const [, year, month, day] = match.map(Number);
	const parsed = new Date(Date.UTC(year, month - 1, day));
	if (
		parsed.getUTCFullYear() !== year ||
		parsed.getUTCMonth() !== month - 1 ||
		parsed.getUTCDate() !== day
	) {
		throw new ToolError(`${text} という日付はありません`);
	}
	return text;
}

function requireAmount(value: unknown): number {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 1 ||
		value > MAX_LINE_AMOUNT
	) {
		throw new ToolError("金額は 1 円以上の整数で指定してください");
	}
	return value;
}
