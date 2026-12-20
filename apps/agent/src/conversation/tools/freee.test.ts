import { afterEach, describe, expect, it, vi } from "vitest";
import { type ThreadFileDownloader, ThreadFileError } from "../../chat/files";
import {
	type ExpenseLineTemplate,
	FreeeAccounting,
} from "../../freee/accounting";
import { fakeFreee, freeeError } from "../../freee/accounting.test-helper";
import {
	FREEE_LINK_LOST_REASON,
	type FreeeSession,
	FreeeSessionError,
} from "../../freee/credentials";
import type { Locale } from "../../i18n/locale";
import { alice } from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type { ChatUser, ThreadFile, ToolContext } from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import {
	type FreeeInput,
	type FreeeSessions,
	freeeTool,
	resolveCategory,
} from "./freee";

const ORIGIN = "https://agent.example.com";

const SESSION: FreeeSession = {
	accessToken: "freee-access",
	companyId: 1,
	companyName: "株式会社オムニ",
};

const RECEIPT_FILE: ThreadFile = {
	name: "receipt.jpg",
	mimeType: "image/jpeg",
	size: 4,
	url: "https://files.slack.com/files-pri/T1-F1/receipt.jpg",
};

function setup(
	options: {
		answers?: Parameters<typeof fakeFreee>[0];
		freee?: FreeeSessions;
		files?: ThreadFileDownloader;
		origin?: string | null;
	} = {},
) {
	const api = fakeFreee(options.answers);
	const downloads: ThreadFile[] = [];
	const tool = freeeTool({
		origin: options.origin === undefined ? ORIGIN : options.origin,
		freee: options.freee ?? {
			async session() {
				return SESSION;
			},
		},
		accounting: new FreeeAccounting({ fetch: api.fetch }),
		files: options.files ?? {
			async download(file) {
				downloads.push(file);
				return {
					bytes: new Uint8Array([1, 2, 3, 4]),
					name: file.name,
					mimeType: "image/jpeg",
				};
			},
		},
	});
	return {
		api,
		tool,
		downloads,
		context: (
			user: ChatUser = alice,
			files: ThreadFile[] = [RECEIPT_FILE],
			locale: Locale = "ja",
		) =>
			({
				threadId: "slack:C0DEV:1.0",
				user,
				files,
				locale,
				timeZone: "Asia/Tokyo",
			}) as unknown as ToolContext,
	};
}

function input(overrides: Partial<FreeeInput> = {}): FreeeInput {
	return {
		operation: "create_expense",
		file_number: 1,
		title: "12/24 取引先との会食",
		transaction_date: "2026-12-24",
		amount_yen: 18400,
		description: "取引先との会食 4名",
		...overrides,
	};
}

/** What the conversation does with the {@link ToolError} `promise` rejects with. */
async function told(promise: Promise<unknown>) {
	const error = await promise.catch((thrown: unknown) => thrown);
	expect(error).toBeInstanceOf(ToolError);
	return toolErrorMessage(error, "ja");
}

/** `told` for a reason posted to the thread as is, whose message contains `part`. */
const posted = (part: string) => ({
	message: expect.stringContaining(part),
	expected: true,
	final: true,
});

afterEach(() => {
	vi.restoreAllMocks();
});

function operationsOf(tool: ReturnType<typeof setup>["tool"]) {
	const properties = tool.inputSchema.properties as Record<
		string,
		{ enum?: string[] }
	>;
	return properties.operation?.enum;
}

describe("freee の定義", () => {
	it("登録でき、operation だけを必須にする", () => {
		const [definition] = new ToolRegistry()
			.register(setup().tool)
			.definitions();

		expect(definition.name).toBe("freee");
		expect(definition.input_schema.required).toEqual(["operation"]);
	});

	it("origin があれば connect と create_expense を、無ければ create_expense だけを受ける", () => {
		expect(operationsOf(setup().tool)).toEqual(["connect", "create_expense"]);
		expect(operationsOf(setup({ origin: null }).tool)).toEqual([
			"create_expense",
		]);
	});

	it("知らない operation は、受け付ける operation を並べて断る", async () => {
		const env = setup();

		await expect(
			env.tool.run(
				{ operation: "delete" } as unknown as FreeeInput,
				env.context(),
			),
		).rejects.toThrow(
			new ToolError(
				'operation は connect・create_expense のどれかで指定してください: "delete"',
			),
		);
	});

	it("origin が無ければ connect も知らない operation として断る", async () => {
		const env = setup({ origin: null });

		await expect(
			env.tool.run({ operation: "connect" }, env.context(alice, [], "en")),
		).rejects.toThrow(
			new ToolError('Give the operation as create_expense: "connect"'),
		);
		expect(env.api.calls).toHaveLength(0);
	});
});

describe("freee の create_expense", () => {
	it("領収書をファイルボックスに上げ、それを付けた下書きの経費申請を作る", async () => {
		const env = setup();

		const output = await env.tool.run(
			input({ partner_name: "炭火焼鳥 とりまる" }),
			env.context(),
		);

		expect(output).toEqual({
			status: "created",
			company: "株式会社オムニ",
			application_number: expect.anything(),
			title: "12/24 取引先との会食",
			amount_yen: 18400,
			category: null,
		});
		expect(env.downloads).toEqual([RECEIPT_FILE]);
		const [upload, expense] = env.api.calls;
		expect(upload.url.pathname).toBe("/api/1/receipts");
		expect(upload.headers.get("authorization")).toBe("Bearer freee-access");
		expect(upload.form?.get("company_id")).toBe("1");
		expect(upload.form?.get("receipt_metadatum_amount")).toBe("18400");
		expect(upload.form?.get("receipt_metadatum_issue_date")).toBe("2026-12-24");
		expect(upload.form?.get("receipt_metadatum_partner_name")).toBe(
			"炭火焼鳥 とりまる",
		);
		expect(expense.url.pathname).toBe("/api/1/expense_applications");
		expect(expense.json).toMatchObject({
			company_id: 1,
			title: "12/24 取引先との会食",
			draft: true,
			purchase_lines: [
				{
					transaction_date: "2026-12-24",
					expense_application_lines: [
						{ description: "取引先との会食 4名", amount: 18400 },
					],
				},
			],
		});
		const line = (
			expense.json as {
				purchase_lines: { expense_application_lines: object[] }[];
			}
		).purchase_lines[0].expense_application_lines[0];
		expect(line).not.toHaveProperty("expense_application_line_template_id");
	});

	it("経費科目の名前を科目の ID にして明細に付ける", async () => {
		const env = setup();

		const output = await env.tool.run(
			input({ category: "接待交際費" }),
			env.context(),
		);

		expect(output).toMatchObject({ status: "created", category: "接待交際費" });
		const expense = env.api.calls.find(
			(call) => call.url.pathname === "/api/1/expense_applications",
		);
		expect(expense?.json).toMatchObject({
			purchase_lines: [
				{
					expense_application_lines: [
						{ expense_application_line_template_id: 2 },
					],
				},
			],
		});
	});

	it("経費科目が絞れなければ、freee に何も上げずに候補を返す", async () => {
		const env = setup();

		const output = await env.tool.run(
			input({ category: "旅費" }),
			env.context(),
		);

		expect(output).toEqual({
			status: "ask_category",
			reason: "no_match",
			category: "旅費",
			candidates: ["会議費", "接待交際費"],
		});
		expect(env.downloads).toHaveLength(0);
		expect(env.api.calls.map((call) => call.url.pathname)).toEqual([
			"/api/1/expense_application_line_templates",
		]);
	});

	it("ファイルが無ければ、上げるよう返す", async () => {
		const env = setup();

		expect(await told(env.tool.run(input(), env.context(alice, [])))).toEqual(
			posted("領収書のファイルが見当たりません"),
		);
	});

	it("無い番号のファイルは、モデルに直させる", async () => {
		const env = setup();

		expect(
			await told(env.tool.run(input({ file_number: 2 }), env.context())),
		).toMatchObject({
			message: expect.stringContaining("ファイルの番号は 1 から 1"),
			final: false,
		});
	});

	it("日付と金額を確かめ、モデルに直させる", async () => {
		const env = setup();

		expect(
			await told(
				env.tool.run(input({ transaction_date: "2026-02-30" }), env.context()),
			),
		).toMatchObject({
			message: expect.stringContaining("2026-02-30 という日付はありません"),
			final: false,
		});
		expect(
			await told(env.tool.run(input({ amount_yen: 0 }), env.context())),
		).toMatchObject({
			message: expect.stringContaining("金額は 1 円以上の整数"),
			final: false,
		});
		expect(env.api.calls).toHaveLength(0);
	});

	it("freee と連携していなければ、連携するよう返す", async () => {
		const env = setup({
			freee: {
				async session() {
					return null;
				},
			},
		});

		expect(await told(env.tool.run(input(), env.context()))).toEqual(
			posted("先に「freee と連携して」と頼んでください"),
		);
	});

	it("連携が切れていれば、その理由をそのまま返す", async () => {
		const env = setup({
			freee: {
				async session() {
					throw new FreeeSessionError(FREEE_LINK_LOST_REASON);
				},
			},
		});

		expect(await told(env.tool.run(input(), env.context()))).toEqual(
			posted(FREEE_LINK_LOST_REASON),
		);
	});

	it.each<[string, ThreadFileError, string]>([
		[
			"画像でも PDF でもないファイル",
			new ThreadFileError("unsupported_type", "対応していません"),
			"「receipt.jpg」は画像でも PDF でもない",
		],
		[
			"大きすぎるファイル",
			new ThreadFileError("too_large", "大きすぎます"),
			"「receipt.jpg」は 20 MB を超えるため上げられません",
		],
		[
			"読めないファイル",
			new ThreadFileError("forbidden", "ファイルを読む権限がありません"),
			"ファイルを読む権限がありません",
		],
	])("%s は上げず、理由をそのまま投稿させる", async (_, failure, part) => {
		const env = setup({
			files: {
				async download() {
					throw failure;
				},
			},
		});

		expect(await told(env.tool.run(input(), env.context()))).toEqual(
			posted(part),
		);
		expect(env.api.calls).toHaveLength(0);
	});

	it("下書きが作れなかったときは、領収書は上がっていると添える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const env = setup({
			answers: { expenses: () => freeeError(400, "発生日が不正です") },
		});

		const { message, final } = await told(env.tool.run(input(), env.context()));

		expect(message).toContain("（発生日が不正です）");
		expect(message).toContain(
			"領収書は freee のファイルボックスに上がっています",
		);
		expect(final).toBe(true);
	});

	it("領収書を上げる前に freee が内容を受け付けなければ、モデルに直させる", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const env = setup({
			answers: { receipts: () => freeeError(400, "発生日が不正です") },
		});

		expect(await told(env.tool.run(input(), env.context()))).toMatchObject({
			message: expect.stringContaining("経費科目を見直してください"),
			final: false,
		});
	});

	it.each<[string, number, string]>([
		["連携を受け付けない", 401, "もう一度「freee と連携して」"],
		["断った", 403, "事業所のプランで経費精算が使えるか"],
		["止めた", 429, "しばらくおいてからやり直してください"],
		[
			"答えない",
			503,
			"freee から答えが得られませんでした。しばらくしてからやり直してください",
		],
	])("freee が%sときは、そのまま投稿させる", async (_, status, part) => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		const env = setup({
			answers: { receipts: () => freeeError(status, "だめです") },
		});

		expect(await told(env.tool.run(input(), env.context()))).toEqual(
			posted(part),
		);
	});

	it("英語のスレッドでは断る理由を英語にし、freee が返した理由はそのまま添える", async () => {
		const env = setup({
			answers: { expenses: () => freeeError(400, "発生日が不正です") },
		});
		const en = (files: ThreadFile[] = [RECEIPT_FILE]) =>
			env.context(alice, files, "en");

		await expect(env.tool.run(input({ title: " " }), en())).rejects.toThrow(
			new ToolError("Give the title"),
		);
		await expect(
			env.tool.run(input({ partner_name: "x".repeat(251) }), en()),
		).rejects.toThrow(new ToolError("Keep the payee within 250 characters"));
		await expect(env.tool.run(input(), en([]))).rejects.toThrow(
			"No receipt file was found",
		);
		await expect(env.tool.run(input(), en())).rejects.toThrow(
			new ToolError(
				"freee didn't accept the details (発生日が不正です). Check the date, amount and expense category (The receipt is already in freee's file box. Trying again uploads the same receipt once more)",
				{ final: true },
			),
		);
	});
});

describe("resolveCategory", () => {
	const templates: ExpenseLineTemplate[] = [
		[1, "会議費"],
		[2, "接待交際費"],
		[3, "交際費（社内）"],
	].map(([id, name]) => ({
		id: id as number,
		name: name as string,
		accountItemName: "交際費",
		requiredReceipt: true,
	}));

	it("名前がそのまま合う科目を、部分一致より先に選ぶ", () => {
		expect(resolveCategory(templates, "会議費")).toMatchObject({
			kind: "found",
			template: { id: 1 },
		});
	});

	it("部分一致が複数あれば候補を返す", () => {
		expect(resolveCategory(templates, "交際費")).toEqual({
			kind: "ambiguous",
			candidates: ["接待交際費", "交際費（社内）"],
		});
	});
});
