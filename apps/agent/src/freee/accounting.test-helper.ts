/**
 * A fake freee 会計 API shaped as its OpenAPI schema documents the answers, for the client's tests and those of
 * the tools that use it.
 */

/** A `users/me?companies=true` answer: a user in two companies. */
export const ME = {
	user: {
		id: 101,
		email: "alice@example.com",
		display_name: "Alice",
		first_name: null,
		last_name: null,
		companies: [
			{
				id: 1,
				display_name: "オムニ株式会社",
				role: "admin",
				use_custom_role: false,
			},
			{
				id: 2,
				display_name: "別会社",
				role: "self_only",
				use_custom_role: false,
			},
		],
	},
};

/** A `receipts` answer for an uploaded receipt. */
export const RECEIPT = {
	receipt: {
		id: 606,
		status: "confirmed",
		mime_type: "image/jpeg",
		origin: "public_api",
		created_at: "2026-12-01T10:00:00+09:00",
		user: { id: 101, email: "alice@example.com", display_name: "Alice" },
	},
};

/** An `expense_applications` answer for a created draft. */
export const EXPENSE_APPLICATION = {
	expense_application: {
		id: 3001,
		company_id: 1,
		title: "会食",
		issue_date: "2026-12-01",
		status: "draft",
		application_number: "1",
		applicant_id: 101,
		total_amount: 12000,
	},
};

/** An expense line template as `expense_application_line_templates` lists it. */
export function lineTemplate(id: number, name: string) {
	return {
		id,
		name,
		account_item_id: 900 + id,
		account_item_name: "交際費",
		tax_code: 136,
		tax_name: "課対仕入10%",
		description: "",
		line_description: "",
		required_receipt: id % 2 === 0,
	};
}

/** One request the fake received, with its body read. */
export interface FreeeCall {
	method: string;
	url: URL;
	headers: Headers;
	json: unknown;
	form: FormData | null;
}

/**
 * A fake freee API that records each request and answers by path with the given functions, or with the
 * fixtures above; an unknown path is 404.
 */
export function fakeFreee(
	answers: {
		me?: () => Response;
		receipts?: () => Response;
		templates?: (url: URL) => Response;
		expenses?: () => Response;
	} = {},
) {
	const calls: FreeeCall[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const headers = new Headers(init?.headers);
		const body = init?.body;
		calls.push({
			method: init?.method ?? "GET",
			url,
			headers,
			json: typeof body === "string" ? JSON.parse(body) : null,
			form: body instanceof FormData ? body : null,
		});
		switch (url.pathname) {
			case "/api/1/users/me":
				return (answers.me ?? (() => Response.json(ME)))();
			case "/api/1/receipts":
				return (
					answers.receipts ?? (() => Response.json(RECEIPT, { status: 201 }))
				)();
			case "/api/1/expense_application_line_templates":
				return (
					answers.templates ??
					(() =>
						Response.json({
							expense_application_line_templates: [
								lineTemplate(1, "会議費"),
								lineTemplate(2, "接待交際費"),
							],
						}))
				)(url);
			case "/api/1/expense_applications":
				return (
					answers.expenses ??
					(() => Response.json(EXPENSE_APPLICATION, { status: 201 }))
				)();
			default:
				return Response.json(
					{
						status_code: 404,
						errors: [{ type: "status", messages: ["not found"] }],
					},
					{ status: 404 },
				);
		}
	}) as typeof fetch;
	return { fetch: fetcher, calls };
}

/** freee's usual error body. */
export function freeeError(status: number, ...messages: string[]): Response {
	return Response.json(
		{ status_code: status, errors: [{ type: "validation", messages }] },
		{ status },
	);
}
