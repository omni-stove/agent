import { describe, expect, it } from "vitest";
import { fakeD1, registerUsersIn } from "../../d1.test-helper";
import type { Locale } from "../../i18n/locale";
import { plannerApi } from "../../planner/api";
import {
	D1ReferenceLedger,
	type SnapshotBucket,
} from "../../references/ledger";
import {
	type ReferenceLedger,
	ReferenceReadError,
	type ReferenceSnapshot,
} from "../../references/types";
import type {
	ChatUser,
	Env,
	ToolContext,
	ToolResultBlock,
	UserRegistry,
} from "../../types";
import { NOT_REGISTERED_REASON } from "../../users/access";
import { D1UserRegistry } from "../../users/registry";
import { ToolError } from "../errors";
import { postedRejection } from "../posted-error.test-helper";
import { type ReferenceInput, referenceTool } from "./reference";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const mallory: ChatUser = { platform: "slack", userId: "U0MALLORY" };
const issue = { repo: "acme/app" as const, issueNumber: 3 };
const TOKEN = "planner-token";

const snapshot = (url: string, title: string): ReferenceSnapshot => ({
	title,
	url,
	contentType: "text/markdown",
	body: `# ${title}`,
});

const unusedLedger: ReferenceLedger = {
	add: async () => {
		throw new Error("nothing is stored without a parent issue");
	},
	list: async () => {
		throw new Error("nothing is listed without a parent issue");
	},
	remove: async () => {
		throw new Error("nothing is removed without a parent issue");
	},
};
const unusedFiles = {
	download: async (): Promise<never> => {
		throw new Error("no file is downloaded without a parent issue");
	},
};
const unusedUsers = new Proxy({} as UserRegistry, {
	get: () => async () => {
		throw new Error("no registration is checked without a parent issue");
	},
});

function setup() {
	const { db, sqlite } = fakeD1();
	const objects = new Map<string, string>();
	const bucket = {
		put: async (key: string, value: string) => {
			objects.set(key, value);
			return null;
		},
		get: async (key: string) => {
			const body = objects.get(key);
			return body === undefined
				? null
				: { body: new Blob([body]).stream(), size: body.length };
		},
		delete: async (keys: string | string[]) => {
			for (const key of [keys].flat()) {
				objects.delete(key);
			}
		},
	};
	let nextId = 0;
	const ledger = new D1ReferenceLedger({
		db,
		bucket: bucket as unknown as SnapshotBucket,
		newId: () => `ref${++nextId}`,
	});
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: "U0ALICE", githubLogin: "alice-gh" },
	]);
	const users = new D1UserRegistry({ db });
	const tool = referenceTool({
		reader: { read: async (url) => snapshot(url, "Spec") },
		ledger,
		files: {
			download: async () => {
				throw new Error("not used in these tests");
			},
		},
		users,
		issue,
	});
	const operating =
		(operation: ReferenceInput["operation"]) =>
		(input: Omit<ReferenceInput, "operation">, context: ToolContext) =>
			tool.run({ operation, ...input }, context);
	const remove = { run: operating("remove") };
	const add = { run: operating("add") };
	const context = (user = alice, locale: Locale = "ja") =>
		({
			timeZone: "Asia/Tokyo",
			threadId: "slack:C0DEV:1.0",
			user,
			locale,
			files: [],
		}) as unknown as ToolContext;
	const rows = () =>
		sqlite.prepare("SELECT id, url FROM issue_references").all();
	const planned = async () => {
		const res = await plannerApi().request(
			"https://agent.example.com/api/planner/references?repo=acme/app&issue=3",
			{ headers: { Authorization: `Bearer ${TOKEN}` } },
			{ DB: db, SNAPSHOTS: bucket, AGENT_API_TOKEN: TOKEN } as unknown as Env,
		);
		const body = (await res.json()) as { references: { url: string }[] };
		return body.references.map((reference) => reference.url);
	};
	return { ledger, objects, tool, remove, add, context, rows, planned };
}

describe("reference の remove", () => {
	it("URL で指定した資料の行と原文を消し、planner の一覧から外す", async () => {
		const { ledger, objects, remove, context, rows, planned } = setup();
		await ledger.add(issue, snapshot("https://a.example/1", "議事録"));
		await ledger.add(issue, snapshot("https://b.example/2", "仕様"));
		expect(await planned()).toEqual([
			"https://a.example/1",
			"https://b.example/2",
		]);

		const output = await remove.run(
			{ url: " https://a.example/1 " },
			context(),
		);

		expect(output).toEqual({
			reply: [
				"判断材料から外しました: 議事録",
				"次に計画するときからこの資料は使いません",
			].join("\n"),
			title: "議事録",
			url: "https://a.example/1",
		});
		expect(rows()).toEqual([{ id: "ref2", url: "https://b.example/2" }]);
		expect([...objects.keys()]).toEqual(["references/ref2"]);
		expect(await planned()).toEqual(["https://b.example/2"]);
	});

	it("登録の無い URL は理由を付けて断り、何も消さない", async () => {
		const { ledger, remove, context, rows } = setup();
		await ledger.add(issue, snapshot("https://a.example/1", "議事録"));

		const removing = remove.run({ url: "https://z.example" }, context());

		await expect(removing).rejects.toThrow(ToolError);
		await expect(removing).rejects.toThrow(
			"https://z.example はこの依頼の判断材料に登録されていないため外せません",
		);
		await expect(postedRejection(removing)).resolves.toBeNull();
		expect(rows()).toHaveLength(1);
	});

	it("別の親 Issue の資料は外せない", async () => {
		const { ledger, remove, context, rows } = setup();
		await ledger.add(
			{ ...issue, issueNumber: 4 },
			snapshot("https://a.example/1", "議事録"),
		);

		const removing = remove.run({ url: "https://a.example/1" }, context());

		await expect(removing).rejects.toThrow(/登録されていないため外せません/);
		expect(rows()).toHaveLength(1);
	});

	it("空の URL と未登録のユーザーは断る", async () => {
		const { ledger, remove, context, rows } = setup();
		await ledger.add(issue, snapshot("https://a.example/1", "議事録"));

		const empty = remove.run({ url: "  " }, context());
		await expect(empty).rejects.toThrow("外す資料のリンクが空です");
		await expect(postedRejection(empty)).resolves.toBeNull();
		const unregistered = remove.run(
			{ url: "https://a.example/1" },
			context(mallory),
		);
		await expect(postedRejection(unregistered)).resolves.toBe(
			NOT_REGISTERED_REASON,
		);
		expect(rows()).toHaveLength(1);
	});

	it("未登録のユーザーの資料の追加は、理由をそのまま投稿して断る", async () => {
		const { add, context, rows } = setup();
		const adding = add.run({ url: "https://a.example/1" }, context(mallory));
		await expect(postedRejection(adding)).resolves.toBe(NOT_REGISTERED_REASON);
		expect(rows()).toEqual([]);
	});
});

describe("reference の操作", () => {
	it("親 Issue があれば add と remove だけを出し、read は理由を付けて断る", async () => {
		const { tool, context, rows } = setup();
		expect(tool.inputSchema.properties).toMatchObject({
			operation: { enum: ["add", "remove"] },
			url: { type: "string" },
			file: { type: "integer" },
		});
		expect(tool.readOnly).toBeUndefined();

		const reading = tool.run(
			{ operation: "read", url: "https://a.example/1" },
			context(),
		);
		await expect(reading).rejects.toThrow(
			'operation は add・remove のどれかで指定してください: "read"',
		);
		await expect(postedRejection(reading)).resolves.toBeNull();
		expect(rows()).toEqual([]);
	});

	it("理由が渡されれば read だけを出し、add と remove はその理由で断る", async () => {
		const read: string[] = [];
		const tool = referenceTool({
			reader: {
				read: async (url) => {
					read.push(url);
					return snapshot(url, "Spec");
				},
			},
			ledger: unusedLedger,
			files: unusedFiles,
			users: unusedUsers,
			issue: "依頼はもう起票済みです",
		});
		expect(tool.inputSchema).toMatchObject({
			properties: { operation: { enum: ["read"] } },
			required: ["operation", "url"],
		});
		expect(tool.inputSchema.properties).not.toHaveProperty("file");
		expect(tool.readOnly).toBe(true);
		const context = {
			timeZone: "Asia/Tokyo",
			threadId: "slack:C0DEV:1.0",
			user: alice,
			locale: "ja",
			files: [],
		} as unknown as ToolContext;

		for (const operation of ["add", "remove"] as const) {
			const refused = tool.run(
				{ operation, url: "https://a.example/1" },
				context,
			);
			await expect(refused).rejects.toThrow(ToolError);
			await expect(postedRejection(refused)).resolves.toBe(
				"依頼はもう起票済みです",
			);
		}
		await expect(
			tool.run({ operation: "move" as "read", url: "https://a" }, context),
		).rejects.toThrow('operation は read のどれかで指定してください: "move"');
		expect(read).toEqual([]);
	});
});

describe("英語のスレッドの判断材料の tool", () => {
	it("足す・読み直す・外すの返事を英語で書く", async () => {
		const { add, remove, context } = setup();
		const english = context(alice, "en");

		expect(
			await add.run({ url: "https://a.example/1" }, english),
		).toMatchObject({
			reply:
				"Added to the materials: Spec\nThe planner reads it the next time it plans",
		});
		expect(
			await add.run({ url: "https://a.example/1" }, english),
		).toMatchObject({
			reply: "Read again: Spec\nThe planner reads it the next time it plans",
		});
		expect(
			await remove.run({ url: "https://a.example/1" }, english),
		).toMatchObject({
			reply: "Removed from the materials: Spec\nThe next plan will not use it",
		});
	});

	it("依頼の無いスレッドの断る理由も英語で書く", async () => {
		const { context } = setup();
		const reading = referenceTool({
			reader: { read: async (url) => snapshot(url, "Spec") },
			ledger: unusedLedger,
			files: unusedFiles,
			users: unusedUsers,
			issue: "No request",
		});
		await expect(
			reading.run({ operation: "read", file: 1 }, context(alice, "en")),
		).rejects.toThrow(
			"Attached files are taken only to add to the materials of a request being planned or waiting for answers. Pass the material to read as a link",
		);
	});

	it("断る理由を英語で書く", async () => {
		const { add, remove, context } = setup();
		const english = context(alice, "en");
		await expect(add.run({ url: " " }, english)).rejects.toThrow(
			"The material's link is empty",
		);
		await expect(remove.run({ url: " " }, english)).rejects.toThrow(
			"The link of the material to remove is empty",
		);
		await expect(
			remove.run({ url: "https://z.example" }, english),
		).rejects.toThrow(
			"https://z.example is not one of this request's materials, so it cannot be removed. Give a link from the list of materials",
		);
	});
});

describe("依頼の無いスレッドの reference の read", () => {
	function reading(
		read: (url: string, requester: ChatUser) => ReferenceSnapshot,
	) {
		const requesters: ChatUser[] = [];
		const reference = referenceTool({
			reader: {
				read: async (url, requester) => {
					requesters.push(requester);
					return read(url, requester);
				},
			},
			ledger: unusedLedger,
			files: unusedFiles,
			users: unusedUsers,
			issue: "このスレッドには依頼がありません",
		});
		const tool = {
			run: (input: Omit<ReferenceInput, "operation">, context: ToolContext) =>
				reference.run({ operation: "read", ...input }, context),
		};
		return { tool, requesters };
	}
	const context = (user = alice, locale: Locale = "ja") =>
		({
			timeZone: "Asia/Tokyo",
			threadId: "slack:C0DEV:1.0",
			user,
			locale,
			files: [{ name: "spec.pdf" }],
		}) as unknown as ToolContext;
	const notionPage = (url: string): ReferenceSnapshot => ({
		title: "Notion: 仕様",
		url,
		contentType: "application/json",
		body: JSON.stringify({
			page: { object: "page", id: "p" },
			truncated: false,
			blocks: [
				{
					object: "block",
					id: "b1",
					type: "heading_2",
					heading_2: { rich_text: [{ plain_text: "目的" }] },
				},
				{
					object: "block",
					id: "b2",
					type: "paragraph",
					paragraph: { rich_text: [{ plain_text: "ログインを速くする" }] },
				},
			],
		}),
	});

	it("頼んだ人の権限で読み、保存せずに中身を Markdown で返す。登録の無い人でも読める", async () => {
		const { tool, requesters } = reading(notionPage);

		const url = "https://www.notion.so/spec-0123456789abcdef0123456789abcdef";

		const output = await tool.run({ url: ` ${url} ` }, context(mallory));

		expect(output).toEqual({
			title: "Notion: 仕様",
			url,
			content: "## 目的\nログインを速くする",
			truncated: false,
		});
		expect(requesters).toEqual([mallory]);
	});

	it("長い中身は上限で切り、切ったことを返す", async () => {
		const { tool } = reading((url) => ({
			title: "Google Docs: 議事録",
			url,
			contentType: "text/markdown",
			body: "あ".repeat(60_000),
		}));

		const output = await tool.run(
			{ url: "https://docs.google.com/document/d/abc/edit" },
			context(),
		);

		expect(output).toMatchObject({
			truncated: true,
			note: "長いため先頭の 50000 文字だけを読みました。続きは読んでいません",
		});
		expect("content" in output && output.content).toBe("あ".repeat(50_000));
	});

	it("スライドは PDF の、Figma は画像のブロックで返す", async () => {
		const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
		const image = new Uint8Array([0xff, 0xd8, 0xff]);
		const { tool } = reading((url) =>
			url.includes("figma")
				? {
						title: "Figma: App / Login",
						url,
						contentType: "image/jpeg",
						body: image,
					}
				: {
						title: "Google Slides: 提案",
						url,
						contentType: "application/pdf",
						body: pdf,
					},
		);

		const slides = await tool.run(
			{ url: "https://docs.google.com/presentation/d/abc/edit" },
			context(),
		);
		const figma = await tool.run(
			{ url: "https://www.figma.com/design/KEY/App?node-id=1-2" },
			context(),
		);

		expect("resultBlocks" in slides && slides.resultBlocks).toEqual([
			{
				type: "text",
				text: JSON.stringify({
					title: "Google Slides: 提案",
					url: "https://docs.google.com/presentation/d/abc/edit",
				}),
			},
			{
				type: "document",
				title: "Google Slides: 提案",
				source: {
					type: "base64",
					media_type: "application/pdf",
					data: Buffer.from(pdf).toString("base64"),
				},
			},
		] satisfies ToolResultBlock[]);
		expect("resultBlocks" in figma && figma.resultBlocks[1]).toEqual({
			type: "image",
			source: {
				type: "base64",
				media_type: "image/jpeg",
				data: Buffer.from(image).toString("base64"),
			},
		});
	});

	it("添付ファイルは受けず、モデルに理由を返す", async () => {
		const { tool, requesters } = reading(notionPage);

		const adding = tool.run({ file: 1 }, context());

		await expect(adding).rejects.toThrow(
			"添付ファイルは、計画中か回答待ちの依頼の判断材料に足すときだけ受け取れます。読む資料はリンクで渡してください",
		);
		await expect(postedRejection(adding)).resolves.toBeNull();
		expect(requesters).toEqual([]);
	});

	it("読めない資料とリンクの無い呼び出しは理由を付けて断る", async () => {
		const { tool } = reading(() => {
			throw new ReferenceReadError(
				"Notion の integration にこのページが共有されていません",
			);
		});

		await expect(
			postedRejection(tool.run({ url: "https://www.notion.so/x" }, context())),
		).resolves.toBe("Notion の integration にこのページが共有されていません");
		await expect(tool.run({ url: " " }, context())).rejects.toThrow(
			"資料のリンクが空です",
		);
	});

	it("中身を読めない種類のファイルは理由を付けて断る", async () => {
		const { tool } = reading((url) => ({
			title: "Google Drive: 見積.xlsx",
			url,
			contentType:
				"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
			body: new Uint8Array([0x50, 0x4b]),
		}));

		await expect(
			postedRejection(
				tool.run(
					{ url: "https://drive.google.com/file/d/abc/view" },
					context(),
				),
			),
		).resolves.toBe(
			"この種類のファイル（application/vnd.openxmlformats-officedocument.spreadsheetml.sheet）は中身を読めません。読めるのは PDF・画像・テキストのファイルと、Google ドキュメント・スプレッドシート・スライドです",
		);
	});
});
