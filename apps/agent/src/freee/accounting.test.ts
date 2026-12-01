import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type DraftExpense,
	FreeeAccounting,
	FreeeApiError,
	MAX_LINE_AMOUNT,
} from "./accounting";
import { fakeFreee, freeeError, lineTemplate } from "./accounting.test-helper";

const TOKEN = "access-token-secret";

function draft(overrides: Partial<DraftExpense> = {}): DraftExpense {
	return {
		companyId: 1,
		title: "会食",
		description: "A 社との打ち合わせ",
		transactionDate: "2026-11-30",
		receiptId: 606,
		lines: [{ templateId: 2, description: "会食 4 名", amount: 12000 }],
		...overrides,
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("FreeeAccounting.me", () => {
	it("トークンを Bearer で送り、ユーザーと所属する事業所を返す", async () => {
		const freee = fakeFreee();

		const me = await new FreeeAccounting({ fetch: freee.fetch }).me(TOKEN);

		expect(me).toEqual({
			id: 101,
			email: "alice@example.com",
			displayName: "Alice",
			companies: [
				{ id: 1, displayName: "オムニ株式会社", role: "admin" },
				{ id: 2, displayName: "別会社", role: "self_only" },
			],
		});
		const [call] = freee.calls;
		expect(call.url.toString()).toBe(
			"https://api.freee.co.jp/api/1/users/me?companies=true",
		);
		expect(call.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
	});

	it("user の無い答えは invalid_response にする", async () => {
		const freee = fakeFreee({ me: () => Response.json({}) });

		await expect(
			new FreeeAccounting({ fetch: freee.fetch }).me(TOKEN),
		).rejects.toMatchObject({ kind: "invalid_response" });
	});
});

describe("FreeeAccounting.uploadReceipt", () => {
	it("ファイルと分かっている項目だけを multipart で送り、証憑の ID を返す", async () => {
		const freee = fakeFreee();

		const receipt = await new FreeeAccounting({
			fetch: freee.fetch,
		}).uploadReceipt(TOKEN, {
			companyId: 1,
			file: {
				bytes: new Uint8Array([1, 2, 3]),
				name: "receipt.jpg",
				mimeType: "image/jpeg",
			},
			description: "会食",
			issueDate: "2026-11-30",
			amount: 12000,
			partnerName: null,
		});

		expect(receipt).toEqual({ id: 606 });
		const form = freee.calls[0].form;
		expect(freee.calls[0].method).toBe("POST");
		expect(form?.get("company_id")).toBe("1");
		expect(form?.get("description")).toBe("会食");
		expect(form?.get("receipt_metadatum_issue_date")).toBe("2026-11-30");
		expect(form?.get("receipt_metadatum_amount")).toBe("12000");
		expect(form?.has("receipt_metadatum_partner_name")).toBe(false);
		const file = form?.get("receipt") as File;
		expect(file.name).toBe("receipt.jpg");
		expect(file.type).toBe("image/jpeg");
		expect(new Uint8Array(await file.arrayBuffer())).toEqual(
			new Uint8Array([1, 2, 3]),
		);
	});
});

describe("FreeeAccounting.expenseLineTemplates", () => {
	it("100 件ずつ読み、足りないページで止める", async () => {
		const freee = fakeFreee({
			templates: (url) => {
				const offset = Number(url.searchParams.get("offset"));
				const size = offset === 0 ? 100 : 1;
				return Response.json({
					expense_application_line_templates: Array.from(
						{ length: size },
						(_, i) => lineTemplate(offset + i + 1, `科目 ${offset + i + 1}`),
					),
				});
			},
		});

		const templates = await new FreeeAccounting({
			fetch: freee.fetch,
		}).expenseLineTemplates(TOKEN, 1);

		expect(templates).toHaveLength(101);
		expect(templates[1]).toEqual({
			id: 2,
			name: "科目 2",
			accountItemName: "交際費",
			requiredReceipt: true,
		});
		expect(
			freee.calls.map((call) => Object.fromEntries(call.url.searchParams)),
		).toEqual([
			{ company_id: "1", offset: "0", limit: "100" },
			{ company_id: "1", offset: "100", limit: "100" },
		]);
	});
});

describe("FreeeAccounting.createDraftExpense", () => {
	it("draft: true で、証憑を付けた申請行に明細を入れて作る", async () => {
		const freee = fakeFreee();

		const created = await new FreeeAccounting({
			fetch: freee.fetch,
		}).createDraftExpense(
			TOKEN,
			draft({
				lines: [
					{ templateId: 2, description: "会食 4 名", amount: 12000 },
					{ templateId: null, description: "タクシー", amount: 1500 },
				],
			}),
		);

		expect(created).toEqual({
			id: 3001,
			applicationNumber: "1",
			status: "draft",
		});
		const call = freee.calls[0];
		expect(call.headers.get("content-type")).toBe("application/json");
		expect(call.json).toEqual({
			company_id: 1,
			title: "会食",
			description: "A 社との打ち合わせ",
			draft: true,
			purchase_lines: [
				{
					transaction_date: "2026-11-30",
					receipt_id: 606,
					expense_application_lines: [
						{
							description: "会食 4 名",
							amount: 12000,
							expense_application_line_template_id: 2,
						},
						{ description: "タクシー", amount: 1500 },
					],
				},
			],
		});
	});

	it.each([
		["題名が 250 文字を超える", draft({ title: "あ".repeat(251) })],
		[
			"明細の内容が 250 文字を超える",
			draft({
				lines: [{ templateId: null, description: "あ".repeat(251), amount: 1 }],
			}),
		],
		[
			"金額が整数でない",
			draft({ lines: [{ templateId: null, description: "x", amount: 1.5 }] }),
		],
		[
			"金額が上限を超える",
			draft({
				lines: [
					{ templateId: null, description: "x", amount: MAX_LINE_AMOUNT + 1 },
				],
			}),
		],
		["明細が無い", draft({ lines: [] })],
	])("%s ときは送らずに投げる", async (_, input) => {
		const freee = fakeFreee();

		await expect(
			new FreeeAccounting({ fetch: freee.fetch }).createDraftExpense(
				TOKEN,
				input,
			),
		).rejects.toThrow(RangeError);
		expect(freee.calls).toHaveLength(0);
	});
});

describe("FreeeApiError", () => {
	it.each([
		[401, "unauthorized"],
		[403, "forbidden"],
		[429, "rate_limited"],
		[400, "bad_request"],
		[404, "bad_request"],
		[422, "bad_request"],
		[503, "unavailable"],
	])("%i を %s にし、freee のメッセージを残す", async (status, kind) => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const freee = fakeFreee({
			me: () => freeeError(status, "一つ目", "二つ目"),
		});

		const error = await new FreeeAccounting({ fetch: freee.fetch })
			.me(TOKEN)
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(FreeeApiError);
		expect(error).toMatchObject({
			kind,
			status,
			messages: ["一つ目", "二つ目"],
		});
	});

	it("messages が文字列の形や { message, code } の形も読む", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const single = fakeFreee({
			me: () =>
				Response.json(
					{
						status_code: 400,
						errors: [{ type: "status", messages: "一つだけ" }],
					},
					{ status: 400 },
				),
		});
		const flat = fakeFreee({
			me: () =>
				Response.json(
					{ message: "アクセスが拒否されました", code: "forbidden" },
					{ status: 403 },
				),
		});

		await expect(
			new FreeeAccounting({ fetch: single.fetch }).me(TOKEN),
		).rejects.toMatchObject({ messages: ["一つだけ"] });
		await expect(
			new FreeeAccounting({ fetch: flat.fetch }).me(TOKEN),
		).rejects.toMatchObject({
			kind: "forbidden",
			messages: ["アクセスが拒否されました"],
		});
	});

	it("呼べなければ unreachable にし、トークンはログに出さない", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const failing = (async () => {
			throw new TypeError("network down");
		}) as typeof fetch;

		await expect(
			new FreeeAccounting({ fetch: failing }).me(TOKEN),
		).rejects.toMatchObject({ kind: "unreachable", status: null });
		expect(JSON.stringify(logged.mock.calls)).not.toContain(TOKEN);
	});

	it("成功でも JSON でない答えは invalid_response にする", async () => {
		const freee = fakeFreee({ me: () => new Response("<html>") });

		await expect(
			new FreeeAccounting({ fetch: freee.fetch }).me(TOKEN),
		).rejects.toMatchObject({ kind: "invalid_response" });
	});
});
