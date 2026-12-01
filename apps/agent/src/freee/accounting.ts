/** The origin of freee's public APIs. */
export const FREEE_API_ORIGIN = "https://api.freee.co.jp";

/** The largest amount, in yen, an expense application line takes. */
export const MAX_LINE_AMOUNT = 2147483647;

const MAX_TITLE_LENGTH = 250;
const MAX_LINE_DESCRIPTION_LENGTH = 250;
const TEMPLATE_PAGE_SIZE = 100;
const MAX_TEMPLATE_PAGES = 20;

/** A company the signed-in user belongs to, as `users/me` lists it. */
export interface FreeeCompany {
	id: number;
	displayName: string;
	/** The user's role in the company, e.g. `admin`, `self_only`, `workflow`. */
	role: string;
}

/** The user an access token acts for, with the companies they belong to. */
export interface FreeeUser {
	id: number;
	email: string;
	displayName: string | null;
	companies: FreeeCompany[];
}

/** A receipt to upload to a company's file box (ファイルボックス). */
export interface ReceiptUpload {
	companyId: number;
	file: { bytes: Uint8Array; name: string; mimeType: string };
	/** A memo of up to 255 characters; `null` for none. */
	description: string | null;
	/** The receipt's date, `YYYY-MM-DD`; `null` leaves it to freee's OCR. */
	issueDate: string | null;
	/** The receipt's amount in yen; `null` leaves it to freee's OCR. */
	amount: number | null;
	/** Who issued the receipt; `null` leaves it to freee's OCR. */
	partnerName: string | null;
}

/** An expense item (経費科目) a company offers for expense application lines. */
export interface ExpenseLineTemplate {
	id: number;
	name: string;
	/** The account item (勘定科目) it books to. */
	accountItemName: string;
	/** Whether a line of this item must carry a receipt. */
	requiredReceipt: boolean;
}

/** A line of an expense application. */
export interface DraftExpenseLine {
	/** The {@link ExpenseLineTemplate} (経費科目); `null` to leave it for the applicant to choose in freee. */
	templateId: number | null;
	/** Up to 250 characters. */
	description: string;
	/** In yen, 0–{@link MAX_LINE_AMOUNT}. */
	amount: number;
}

/** A draft expense application with one purchase line that carries one receipt. */
export interface DraftExpense {
	companyId: number;
	/** Up to 250 characters. */
	title: string;
	description: string | null;
	/** When the expense arose, `YYYY-MM-DD`. */
	transactionDate: string;
	/** The receipt's ID in the file box, from {@link FreeeAccounting.uploadReceipt}. */
	receiptId: number;
	lines: DraftExpenseLine[];
}

/** An expense application freee created. */
export interface CreatedExpense {
	id: number;
	applicationNumber: string | null;
	/** `draft` for what {@link FreeeAccounting.createDraftExpense} creates. */
	status: string;
}

/**
 * Why a freee API call gave no answer:
 *
 * - `unauthorized`: 401, the access token is not (or no longer) good.
 * - `forbidden`: 403. freee answers it for a role or plan that does not allow the call, and also for about ten
 *   minutes after an app exceeds its usage limit; `messages` are freee's own words on which.
 * - `rate_limited`: 429, calls too close together.
 * - `bad_request`: 400, 404 or 422, the request was refused; `messages` are freee's own.
 * - `unavailable`: freee answered 5xx.
 * - `unreachable`: no response at all.
 * - `invalid_response`: an answer that is not the JSON documented.
 */
export type FreeeApiErrorKind =
	| "unauthorized"
	| "forbidden"
	| "rate_limited"
	| "bad_request"
	| "unavailable"
	| "unreachable"
	| "invalid_response";

/** A freee API call that gave no usable answer; see {@link FreeeApiErrorKind}. */
export class FreeeApiError extends Error {
	override readonly name = "FreeeApiError";
	readonly kind: FreeeApiErrorKind;
	/** The HTTP status, or `null` when there was no response. */
	readonly status: number | null;
	/** freee's messages on the failure, in Japanese; empty when it gave none. */
	readonly messages: string[];

	constructor(
		kind: FreeeApiErrorKind,
		status: number | null,
		messages: string[],
		options?: ErrorOptions,
	) {
		super(
			`freee ${kind}${status === null ? "" : ` (${status})`}${messages.length === 0 ? "" : `: ${messages.join(" / ")}`}`,
			options,
		);
		this.kind = kind;
		this.status = status;
		this.messages = messages;
	}
}

/**
 * Calls freee 会計's public API as the user whose access token each method is given. It neither gets nor
 * refreshes tokens, and does not retry.
 */
export class FreeeAccounting {
	readonly #fetch: typeof fetch;

	/** @param opts `fetch` defaults to the global one; tests pass a fake freee API. */
	constructor(opts: { fetch?: typeof fetch } = {}) {
		this.#fetch = opts.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns the user `token` acts for and the companies they belong to (`GET /api/1/users/me?companies=true`).
	 *
	 * @throws {FreeeApiError} When freee gives no usable answer.
	 */
	async me(token: string): Promise<FreeeUser> {
		const json = await this.#call(token, "users/me", "GET", "/api/1/users/me", {
			query: { companies: "true" },
		});
		const user = isRecord(json) ? json.user : null;
		if (!isRecord(user)) {
			throw invalid("users/me answered without user");
		}
		const id = integer(user.id);
		const email = text(user.email);
		if (id === null || email === null) {
			throw invalid("users/me answered without id or email");
		}
		const companies = Array.isArray(user.companies) ? user.companies : [];
		return {
			id,
			email,
			displayName: text(user.display_name),
			companies: companies.flatMap((raw): FreeeCompany[] => {
				if (!isRecord(raw)) {
					return [];
				}
				const companyId = integer(raw.id);
				if (companyId === null) {
					return [];
				}
				return [
					{
						id: companyId,
						displayName: text(raw.display_name) ?? String(companyId),
						role: text(raw.role) ?? "",
					},
				];
			}),
		};
	}

	/**
	 * Uploads a receipt to the company's file box (`POST /api/1/receipts`, multipart). The metadata left `null`
	 * is left to freee's OCR.
	 *
	 * @returns The receipt's ID, to put on an expense application.
	 * @throws {FreeeApiError} When freee gives no usable answer.
	 */
	async uploadReceipt(
		token: string,
		input: ReceiptUpload,
	): Promise<{ id: number }> {
		const form = new FormData();
		form.set("company_id", String(input.companyId));
		form.set(
			"receipt",
			new Blob([input.file.bytes], { type: input.file.mimeType }),
			input.file.name,
		);
		if (input.description !== null) {
			form.set("description", input.description);
		}
		if (input.issueDate !== null) {
			form.set("receipt_metadatum_issue_date", input.issueDate);
		}
		if (input.amount !== null) {
			form.set("receipt_metadatum_amount", String(input.amount));
		}
		if (input.partnerName !== null) {
			form.set("receipt_metadatum_partner_name", input.partnerName);
		}
		const json = await this.#call(
			token,
			"receipts",
			"POST",
			"/api/1/receipts",
			{
				body: form,
			},
		);
		const receipt = isRecord(json) ? json.receipt : null;
		const id = isRecord(receipt) ? integer(receipt.id) : null;
		if (id === null) {
			throw invalid("receipts answered without receipt.id");
		}
		return { id };
	}

	/**
	 * Returns every expense item (経費科目) of the company, reading `GET /api/1/expense_application_line_templates`
	 * page by page.
	 *
	 * @throws {FreeeApiError} When freee gives no usable answer.
	 */
	async expenseLineTemplates(
		token: string,
		companyId: number,
	): Promise<ExpenseLineTemplate[]> {
		const templates: ExpenseLineTemplate[] = [];
		for (let page = 0; page < MAX_TEMPLATE_PAGES; page++) {
			const json = await this.#call(
				token,
				"expense_application_line_templates",
				"GET",
				"/api/1/expense_application_line_templates",
				{
					query: {
						company_id: String(companyId),
						offset: String(page * TEMPLATE_PAGE_SIZE),
						limit: String(TEMPLATE_PAGE_SIZE),
					},
				},
			);
			const raw = isRecord(json)
				? json.expense_application_line_templates
				: null;
			if (!Array.isArray(raw)) {
				throw invalid(
					"expense_application_line_templates answered without the list",
				);
			}
			for (const item of raw) {
				if (!isRecord(item)) {
					continue;
				}
				const id = integer(item.id);
				const name = text(item.name);
				if (id === null || name === null) {
					continue;
				}
				templates.push({
					id,
					name,
					accountItemName: text(item.account_item_name) ?? "",
					requiredReceipt: item.required_receipt === true,
				});
			}
			if (raw.length < TEMPLATE_PAGE_SIZE) {
				break;
			}
		}
		return templates;
	}

	/**
	 * Creates a draft expense application (`POST /api/1/expense_applications` with `draft: true`): one purchase
	 * line dated `transactionDate` that carries the receipt, with `lines` under it. A draft goes to no approver;
	 * the applicant reviews and submits it in freee.
	 *
	 * @throws {RangeError} When the title or a line's description is too long, or an amount is not an integer
	 *   in range.
	 * @throws {FreeeApiError} When freee gives no usable answer.
	 */
	async createDraftExpense(
		token: string,
		input: DraftExpense,
	): Promise<CreatedExpense> {
		if (input.title.length > MAX_TITLE_LENGTH) {
			throw new RangeError(
				`the title is longer than ${MAX_TITLE_LENGTH} characters`,
			);
		}
		if (input.lines.length === 0) {
			throw new RangeError("an expense application needs a line");
		}
		const lines = input.lines.map((line) => {
			if (line.description.length > MAX_LINE_DESCRIPTION_LENGTH) {
				throw new RangeError(
					`a line's description is longer than ${MAX_LINE_DESCRIPTION_LENGTH} characters`,
				);
			}
			if (
				!Number.isInteger(line.amount) ||
				line.amount < 0 ||
				line.amount > MAX_LINE_AMOUNT
			) {
				throw new RangeError(
					`a line's amount must be an integer from 0 to ${MAX_LINE_AMOUNT}: ${line.amount}`,
				);
			}
			return {
				description: line.description,
				amount: line.amount,
				...(line.templateId === null
					? {}
					: { expense_application_line_template_id: line.templateId }),
			};
		});
		const body = {
			company_id: input.companyId,
			title: input.title,
			...(input.description === null ? {} : { description: input.description }),
			draft: true,
			purchase_lines: [
				{
					transaction_date: input.transactionDate,
					receipt_id: input.receiptId,
					expense_application_lines: lines,
				},
			],
		};
		const json = await this.#call(
			token,
			"expense_applications",
			"POST",
			"/api/1/expense_applications",
			{ json: body },
		);
		const application = isRecord(json) ? json.expense_application : null;
		const id = isRecord(application) ? integer(application.id) : null;
		if (!isRecord(application) || id === null) {
			throw invalid("expense_applications answered without its id");
		}
		return {
			id,
			applicationNumber: text(application.application_number),
			status: text(application.status) ?? "draft",
		};
	}

	async #call(
		token: string,
		label: string,
		method: "GET" | "POST",
		path: string,
		request: {
			query?: Record<string, string>;
			json?: unknown;
			body?: FormData;
		},
	): Promise<unknown> {
		const url = new URL(path, FREEE_API_ORIGIN);
		for (const [key, value] of Object.entries(request.query ?? {})) {
			url.searchParams.set(key, value);
		}
		const headers: Record<string, string> = {
			Accept: "application/json",
			Authorization: `Bearer ${token}`,
		};
		let body: BodyInit | undefined = request.body;
		if (request.json !== undefined) {
			headers["Content-Type"] = "application/json";
			body = JSON.stringify(request.json);
		}
		let response: Response;
		try {
			response = await this.#fetch(url.toString(), { method, headers, body });
		} catch (error) {
			// The request carries the user's access token, so only the API's name is logged.
			console.error(`freee ${label} could not be called`, error);
			throw new FreeeApiError("unreachable", null, [], { cause: error });
		}
		let json: unknown = null;
		let parsed = true;
		try {
			json = await response.json();
		} catch {
			parsed = false;
		}
		if (response.ok) {
			if (!parsed) {
				throw new FreeeApiError("invalid_response", response.status, []);
			}
			return json;
		}
		const messages = parsed ? messagesOf(json) : [];
		console.warn(
			`freee ${label} failed: ${response.status} ${messages.join(" / ")}`,
		);
		throw new FreeeApiError(
			errorKind(response.status),
			response.status,
			messages,
		);
	}
}

function errorKind(status: number): FreeeApiErrorKind {
	if (status === 401) {
		return "unauthorized";
	}
	if (status === 403) {
		return "forbidden";
	}
	if (status === 429) {
		return "rate_limited";
	}
	if (status >= 500) {
		return "unavailable";
	}
	if (status >= 400) {
		return "bad_request";
	}
	return "invalid_response";
}

/**
 * Reads freee's error body, which comes in several shapes: `{ status_code, errors: [{ type, messages }] }` (with
 * `messages` a list or one string), `{ message, code }`, or `{ error, message }`.
 */
function messagesOf(json: unknown): string[] {
	if (!isRecord(json)) {
		return [];
	}
	if (Array.isArray(json.errors)) {
		return json.errors.flatMap((error): string[] => {
			if (!isRecord(error)) {
				return [];
			}
			const raw = error.messages;
			const list = Array.isArray(raw) ? raw : [raw];
			return list.flatMap((message) => {
				const value = text(message);
				return value === null ? [] : [value];
			});
		});
	}
	const message = text(json.message) ?? text(json.error);
	return message === null ? [] : [message];
}

function invalid(description: string): FreeeApiError {
	return new FreeeApiError("invalid_response", 200, [description]);
}

function integer(value: unknown): number | null {
	return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function text(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
