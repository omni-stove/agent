import { describe, expect, it } from "vitest";
import { DocumentWriteError } from "../documents/types";
import type { Locale } from "../i18n/locale";
import type { ChatUser } from "../types";
import { NotionApiPageWriter } from "./writer";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const parentId = "0123456789abcdef0123456789abcdef";
const parentUuid = "01234567-89ab-cdef-0123-456789abcdef";
const parentUrl = `https://www.notion.so/acme/Spec-${parentId}`;
const newUuid = "fedcba98-7654-3210-fedc-ba9876543210";
const newUrl = "https://www.notion.so/acme/fedcba9876543210fedcba9876543210";

type Handler = (body: Record<string, unknown> | undefined) => unknown;

interface Call {
	route: string;
	body?: Record<string, unknown>;
}

/**
 * A Notion API that answers `METHOD path` (without `/v1/`) with its handler and records the calls. A handler's
 * `{ object: "error", status }` is sent with that status; a route without a handler is not found.
 */
function fakeNotion(
	handlers: Record<string, Handler>,
	{ token }: { token: string | undefined } = { token: "ntn_test" },
	locale: Locale = "ja",
) {
	const calls: Call[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const route = `${init?.method ?? "GET"} ${url.pathname.replace("/v1/", "")}`;
		const body =
			typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
		calls.push({ route, body });
		const headers = new Headers(init?.headers);
		expect(headers.get("Authorization")).toBe("Bearer ntn_test");
		expect(headers.get("Notion-Version")).toBe("2022-06-28");
		const handler = handlers[route];
		const answer =
			handler === undefined
				? notionError(404, "object_not_found")
				: handler(body);
		const status =
			(answer as { object?: string }).object === "error"
				? (answer as { status: number }).status
				: 200;
		return Response.json(answer, { status });
	}) as typeof fetch;
	return {
		calls,
		writer: new NotionApiPageWriter({
			token,
			fetch: fetcher,
			locale: () => locale,
		}),
	};
}

function notionError(status: number, code: string) {
	return { object: "error", status, code, message: `${code} message` };
}

const parentPage = () => ({ object: "page", id: parentUuid, properties: {} });
const createdPage = () => ({ object: "page", id: newUuid, url: newUrl });

/** Answers each append with the IDs `<parent>-<n>`, so nested appends can be told apart. */
function appended(parent: string) {
	let n = 0;
	return (body: Record<string, unknown> | undefined) => ({
		object: "list",
		results: ((body?.children ?? []) as unknown[]).map(() => ({
			object: "block",
			id: `${parent}-${++n}`,
		})),
	});
}

const text = (content: string, extra: Record<string, unknown> = {}) => ({
	type: "text",
	text: { content },
	...extra,
});

const paragraph = (content: string) => ({
	type: "paragraph",
	paragraph: { rich_text: [text(content)] },
});

function create(
	writer: NotionApiPageWriter,
	markdown: string,
	input: { parentUrl?: string; title?: string } = {},
) {
	return writer.create(
		{
			parentUrl: input.parentUrl ?? parentUrl,
			title: input.title ?? "議事録",
			markdown,
		},
		alice,
	);
}

describe("NotionApiPageWriter", () => {
	it("ページを親にすると page_id の下に title を付け、本文を Notion のブロックにして作る", async () => {
		const { writer, calls } = fakeNotion({
			[`GET pages/${parentUuid}`]: parentPage,
			"POST pages": createdPage,
		});
		const markdown = [
			"# 見出し",
			"",
			"本文 **太字** と *斜体* と ~~取消~~ と `code` と [リンク](https://example.com/a) と [相対](./x)",
			"",
			"- 親",
			"  - 子",
			"",
			"1. 一つ目",
			"",
			"- [x] 済み",
			"- [ ] まだ",
			"",
			"```ts",
			"const x = 1;",
			"```",
			"",
			"> 引用",
			"",
			"---",
			"",
			"| 列A | 列B |",
			"| --- | --- |",
			"| 1 | **2** |",
		].join("\n");

		const created = await create(writer, markdown, { title: " 議事録 " });

		expect(created).toEqual({ title: "議事録", url: newUrl });
		expect(calls.map((call) => call.route)).toEqual([
			`GET pages/${parentUuid}`,
			"POST pages",
		]);
		expect(calls[1].body).toEqual({
			parent: { page_id: parentUuid },
			properties: { title: { title: [text("議事録")] } },
			children: [
				{ type: "heading_1", heading_1: { rich_text: [text("見出し")] } },
				{
					type: "paragraph",
					paragraph: {
						rich_text: [
							text("本文 "),
							text("太字", { annotations: { bold: true } }),
							text(" と "),
							text("斜体", { annotations: { italic: true } }),
							text(" と "),
							text("取消", { annotations: { strikethrough: true } }),
							text(" と "),
							text("code", { annotations: { code: true } }),
							text(" と "),
							{
								type: "text",
								text: {
									content: "リンク",
									link: { url: "https://example.com/a" },
								},
							},
							text(" と 相対"),
						],
					},
				},
				{
					type: "bulleted_list_item",
					bulleted_list_item: {
						rich_text: [text("親")],
						children: [
							{
								type: "bulleted_list_item",
								bulleted_list_item: { rich_text: [text("子")] },
							},
						],
					},
				},
				{
					type: "numbered_list_item",
					numbered_list_item: { rich_text: [text("一つ目")] },
				},
				{ type: "to_do", to_do: { rich_text: [text("済み")], checked: true } },
				{
					type: "to_do",
					to_do: { rich_text: [text("まだ")], checked: false },
				},
				{
					type: "code",
					code: { rich_text: [text("const x = 1;")], language: "typescript" },
				},
				{ type: "quote", quote: { rich_text: [text("引用")] } },
				{ type: "divider", divider: {} },
				{
					type: "table",
					table: {
						table_width: 2,
						has_column_header: true,
						has_row_header: false,
						children: [
							{
								type: "table_row",
								table_row: { cells: [[text("列A")], [text("列B")]] },
							},
							{
								type: "table_row",
								table_row: {
									cells: [
										[text("1")],
										[text("2", { annotations: { bold: true } })],
									],
								},
							},
						],
					},
				},
			],
		});
	});

	it("データベースを親にすると database_id の下に、title 型のプロパティにだけタイトルを入れて作る", async () => {
		const dbUuid = "abcdefab-cdef-abcd-efab-cdefabcdefab";
		const { writer, calls } = fakeNotion({
			[`GET databases/${parentUuid}`]: () => ({
				object: "database",
				id: dbUuid,
				properties: {
					状態: { id: "a", type: "select" },
					名前: { id: "title", type: "title" },
					担当: { id: "b", type: "people" },
				},
			}),
			"POST pages": createdPage,
		});

		const created = await create(writer, "本文");

		expect(created).toEqual({ title: "議事録", url: newUrl });
		expect(calls.map((call) => call.route)).toEqual([
			`GET pages/${parentUuid}`,
			`GET databases/${parentUuid}`,
			"POST pages",
		]);
		expect(calls[2].body).toEqual({
			parent: { database_id: dbUuid },
			properties: { 名前: { title: [text("議事録")] } },
			children: [paragraph("本文")],
		});
	});

	it("100 ブロックを超える本文は、作成時に 100 ブロックを送り、残りを 100 件ずつ足す", async () => {
		const { writer, calls } = fakeNotion({
			[`GET pages/${parentUuid}`]: parentPage,
			"POST pages": createdPage,
			[`PATCH blocks/${newUuid}/children`]: appended(newUuid),
		});
		const lines = Array.from({ length: 250 }, (_, i) => `段落${i}`);

		await create(writer, lines.join("\n\n"));

		expect(calls.map((call) => call.route)).toEqual([
			`GET pages/${parentUuid}`,
			"POST pages",
			`PATCH blocks/${newUuid}/children`,
			`PATCH blocks/${newUuid}/children`,
		]);
		expect(calls[1].body?.children).toEqual(lines.slice(0, 100).map(paragraph));
		expect(calls[2].body).toEqual({
			children: lines.slice(100, 200).map(paragraph),
		});
		expect(calls[3].body).toEqual({
			children: lines.slice(200).map(paragraph),
		});
	});

	it("一度に送れない深さの入れ子は、親のブロックを作ってから子を足す", async () => {
		const { writer, calls } = fakeNotion({
			[`GET pages/${parentUuid}`]: parentPage,
			"POST pages": createdPage,
			[`PATCH blocks/${newUuid}/children`]: appended(newUuid),
			[`PATCH blocks/${newUuid}-1/children`]: appended(`${newUuid}-1`),
		});

		await create(writer, "前\n\n- 一\n  - 二\n    - 三\n- 四");

		const item = (content: string, children?: unknown[]) => ({
			type: "bulleted_list_item",
			bulleted_list_item: {
				rich_text: [text(content)],
				...(children === undefined ? {} : { children }),
			},
		});
		expect(calls.map((call) => call.route)).toEqual([
			`GET pages/${parentUuid}`,
			"POST pages",
			`PATCH blocks/${newUuid}/children`,
			`PATCH blocks/${newUuid}-1/children`,
		]);
		expect(calls[1].body?.children).toEqual([paragraph("前")]);
		expect(calls[2].body).toEqual({ children: [item("一"), item("四")] });
		expect(calls[3].body).toEqual({
			children: [item("二", [item("三")])],
		});
	});

	it("2000 文字を超える text は、サロゲートペアを割らずに分ける", async () => {
		const { writer, calls } = fakeNotion({
			[`GET pages/${parentUuid}`]: parentPage,
			"POST pages": createdPage,
		});
		const long = "あ".repeat(4500);
		const emoji = `a${"😀".repeat(1500)}`;

		await create(
			writer,
			`${long}\n\n**${"い".repeat(2001)}**\n\n\`\`\`\n${emoji}\n\`\`\``,
		);

		const [plain, bold, code] = (calls[1].body?.children ?? []) as {
			type: string;
			[key: string]: unknown;
		}[];
		const contents = (block: { type: string; [key: string]: unknown }) =>
			(
				block[block.type] as {
					rich_text: { text: { content: string } }[];
				}
			).rich_text.map((item) => item.text.content);
		expect(contents(plain)).toEqual([
			"あ".repeat(2000),
			"あ".repeat(2000),
			"あ".repeat(500),
		]);
		expect(bold).toEqual({
			type: "paragraph",
			paragraph: {
				rich_text: [
					text("い".repeat(2000), { annotations: { bold: true } }),
					text("い", { annotations: { bold: true } }),
				],
			},
		});
		const codeParts = contents(code);
		expect(codeParts.map((part) => part.length)).toEqual([1999, 1002]);
		expect(codeParts.join("")).toBe(emoji);
	});

	it("100 を超える rich text は続きの段落に分ける", async () => {
		const { writer, calls } = fakeNotion({
			[`GET pages/${parentUuid}`]: parentPage,
			"POST pages": createdPage,
		});
		const words = Array.from({ length: 60 }, (_, i) => `**${i}**`);

		await create(writer, words.join(" "));

		const children = calls[1].body?.children as {
			paragraph: { rich_text: unknown[] };
		}[];
		expect(children.map((block) => block.paragraph.rich_text.length)).toEqual([
			100, 19,
		]);
	});

	describe("エラー", () => {
		const shared = () => ({
			[`GET pages/${parentUuid}`]: parentPage,
		});

		async function failure(
			promise: Promise<unknown>,
		): Promise<DocumentWriteError> {
			const error = await promise.then(
				() => {
					throw new Error("resolved");
				},
				(error: unknown) => error,
			);
			expect(error).toBeInstanceOf(DocumentWriteError);
			return error as DocumentWriteError;
		}

		it("token が無ければ Notion を呼ばずに断る", async () => {
			const { writer, calls } = fakeNotion({}, { token: undefined });
			expect((await failure(create(writer, "本文"))).message).toBe(
				"Notion はまだ設定されていません",
			);
			expect(calls).toEqual([]);
		});

		it.each([
			[
				"not a url",
				"not a url は URL として読めません。親にする Notion のページかデータベースのリンクを渡してください",
			],
			[
				"https://www.notion.so/acme",
				"親にする Notion のページかデータベースのリンク（「リンクをコピー」で取れるもの）を渡してください",
			],
			[
				`https://example.com/Spec-${parentId}`,
				"親にする Notion のページかデータベースのリンク（「リンクをコピー」で取れるもの）を渡してください",
			],
		])("親のリンクが読めなければ断る: %s", async (url, message) => {
			const { writer, calls } = fakeNotion({});
			expect(
				(await failure(create(writer, "本文", { parentUrl: url }))).message,
			).toBe(message);
			expect(calls).toEqual([]);
		});

		it("親がページでもデータベースでも見つからなければ、共有を頼む", async () => {
			const { writer, calls } = fakeNotion({});
			expect((await failure(create(writer, "本文"))).message).toBe(
				"Notion の integration に親のページかデータベースが共有されていません。親の「接続」に agent を追加してください",
			);
			expect(calls.map((call) => call.route)).toEqual([
				`GET pages/${parentUuid}`,
				`GET databases/${parentUuid}`,
			]);
		});

		it("コンテンツを挿入する権限が無ければ、管理者に頼むよう返す", async () => {
			const { writer } = fakeNotion({
				...shared(),
				"POST pages": () => notionError(403, "restricted_resource"),
			});
			expect((await failure(create(writer, "本文"))).message).toBe(
				"Notion の integration にコンテンツを挿入する権限がありません。管理者に integration の「コンテンツを挿入」を有効にしてもらってください",
			);
		});

		it("親を読む権限が無ければ、読み取りの権限を頼む", async () => {
			const { writer } = fakeNotion({
				[`GET pages/${parentUuid}`]: () =>
					notionError(403, "restricted_resource"),
			});
			expect((await failure(create(writer, "本文"))).message).toBe(
				"Notion の integration にコンテンツを読む権限がありません。管理者に integration の「コンテンツを読み取る」を有効にしてもらってください",
			);
		});

		it("429 は時間を置くよう返す", async () => {
			const { writer } = fakeNotion({
				...shared(),
				"POST pages": () => notionError(429, "rate_limited"),
			});
			expect((await failure(create(writer, "本文"))).message).toBe(
				"Notion の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
			);
		});

		it("5xx はステータスを付けて時間を置くよう返す", async () => {
			const { writer } = fakeNotion({
				[`GET pages/${parentUuid}`]: () =>
					notionError(502, "internal_server_error"),
			});
			expect((await failure(create(writer, "本文"))).message).toBe(
				"Notion の API が応答しませんでした（502）。しばらくしてからやり直してください",
			);
		});

		it("親がゴミ箱にあれば作らない", async () => {
			const { writer, calls } = fakeNotion({
				[`GET pages/${parentUuid}`]: () => ({
					...parentPage(),
					archived: true,
				}),
			});
			expect((await failure(create(writer, "本文"))).message).toBe(
				"親の Notion のページかデータベースがゴミ箱にあるため、その下にページを作れません。Notion で元に戻すか、別の親を指定してください",
			);
			expect(calls).toHaveLength(1);
		});

		it("本文を足す途中で失敗したら、作りかけのページをゴミ箱に移す", async () => {
			const { writer, calls } = fakeNotion({
				...shared(),
				"POST pages": createdPage,
				[`PATCH blocks/${newUuid}/children`]: () =>
					notionError(500, "internal_server_error"),
				[`PATCH pages/${newUuid}`]: () => createdPage(),
			});
			const markdown = Array.from({ length: 101 }, (_, i) => `${i}`).join(
				"\n\n",
			);
			expect((await failure(create(writer, markdown))).message).toBe(
				"本文の途中で書き込めなくなったため、作りかけのページをゴミ箱に移しました。Notion の API が応答しませんでした（500）。しばらくしてからやり直してください",
			);
			expect(calls.at(-1)).toEqual({
				route: `PATCH pages/${newUuid}`,
				body: { archived: true },
			});
		});

		it("ゴミ箱に移せなければ、残ったページのリンクを返す", async () => {
			const { writer } = fakeNotion({
				...shared(),
				"POST pages": createdPage,
				[`PATCH blocks/${newUuid}/children`]: () =>
					notionError(429, "rate_limited"),
				[`PATCH pages/${newUuid}`]: () => notionError(429, "rate_limited"),
			});
			const markdown = Array.from({ length: 101 }, (_, i) => `${i}`).join(
				"\n\n",
			);
			expect((await failure(create(writer, markdown))).message).toBe(
				`本文の途中までしか書き込めませんでした。途中までのページが残っているので、Notion で削除してください: ${newUrl}\nNotion の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください`,
			);
		});

		it("英語のスレッドでは理由を英語で返す", async () => {
			const markdown = Array.from({ length: 101 }, (_, i) => `${i}`).join(
				"\n\n",
			);
			const { writer: halfWritten } = fakeNotion(
				{
					...shared(),
					"POST pages": createdPage,
					[`PATCH blocks/${newUuid}/children`]: () =>
						notionError(500, "internal_server_error"),
					[`PATCH pages/${newUuid}`]: () => createdPage(),
				},
				undefined,
				"en",
			);
			const { writer: left } = fakeNotion(
				{
					...shared(),
					"POST pages": createdPage,
					[`PATCH blocks/${newUuid}/children`]: () =>
						notionError(429, "rate_limited"),
					[`PATCH pages/${newUuid}`]: () => notionError(429, "rate_limited"),
				},
				undefined,
				"en",
			);
			const { writer: trashed } = fakeNotion(
				{
					[`GET pages/${parentUuid}`]: () => ({
						...parentPage(),
						archived: true,
					}),
				},
				undefined,
				"en",
			);

			expect((await failure(create(halfWritten, markdown))).message).toBe(
				"Writing stopped partway through the content, so the unfinished page was moved to the trash. The Notion API didn't respond (500). Try again in a while",
			);
			expect((await failure(create(left, markdown))).message).toBe(
				`Only part of the content could be written. The partly written page is still there, so delete it in Notion: ${newUrl}\nThe Notion API's rate limit was reached. Try again in a while`,
			);
			expect((await failure(create(trashed, "Body"))).message).toBe(
				"The parent Notion page or database is in the trash, so no page can be created under it. Restore it in Notion, or choose another parent",
			);
			expect(
				(await failure(create(trashed, "Body", { title: " " }))).message,
			).toBe("The page title is empty");
		});
	});
});

const THREAD_URL = "https://slack.com/archives/C0DEV/p1700000000000100";
const origin = { requesterName: "alice-gh", threadUrl: THREAD_URL };

/** The origin line as the writer turns it into a Notion paragraph. */
const originParagraph = (head: string, thread = "元スレッド") => ({
	type: "paragraph",
	paragraph: {
		rich_text: [
			text(head, { annotations: { italic: true } }),
			{
				type: "text",
				text: { content: thread, link: { url: THREAD_URL } },
				annotations: { italic: true },
			},
		],
	},
});

async function rejection(promise: Promise<unknown>): Promise<string> {
	const error = await promise.then(
		() => {
			throw new Error("resolved");
		},
		(error: unknown) => error,
	);
	expect(error).toBeInstanceOf(DocumentWriteError);
	return (error as DocumentWriteError).message;
}

describe("NotionApiPageWriter の出所の行", () => {
	it("作るページの先頭に、agent が作成・依頼者・元スレッドのリンクの段落を入れる", async () => {
		const { writer, calls } = fakeNotion({
			[`GET pages/${parentUuid}`]: parentPage,
			"POST pages": createdPage,
		});

		await writer.create(
			{ parentUrl, title: "議事録", markdown: "本文" },
			alice,
			origin,
		);

		expect(calls[1].body?.children).toEqual([
			originParagraph("agent が作成 · 依頼: alice-gh · "),
			paragraph("本文"),
		]);
	});

	it("名前が分からなければプラットフォームと ID で依頼者を書く", async () => {
		const { writer, calls } = fakeNotion({
			[`GET pages/${parentUuid}`]: parentPage,
			"POST pages": createdPage,
		});

		await writer.create(
			{ parentUrl, title: "議事録", markdown: "本文" },
			alice,
			{ requesterName: null, threadUrl: THREAD_URL },
		);

		expect(calls[1].body?.children).toEqual([
			originParagraph("agent が作成 · 依頼: slack U0ALICE · "),
			paragraph("本文"),
		]);
	});
});

describe("NotionApiPageWriter.append", () => {
	const pageId = "11111111111111111111111111111111";
	const pageUuid = "11111111-1111-1111-1111-111111111111";
	const pageUrl = `https://www.notion.so/acme/Notes-${pageId}`;
	const page = (extra: Record<string, unknown> = {}) => ({
		object: "page",
		id: pageUuid,
		url: pageUrl,
		properties: {
			Name: {
				type: "title",
				title: [{ plain_text: "定例" }, { plain_text: "メモ" }],
			},
		},
		...extra,
	});
	const append = (
		writer: NotionApiPageWriter,
		markdown: string,
		url = pageUrl,
	) => writer.append({ pageUrl: url, markdown }, alice, origin);

	it("ページの末尾に、出所の行と本文のブロックを足し、タイトルとリンクを返す", async () => {
		const { writer, calls } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => page(),
			[`PATCH blocks/${pageUuid}/children`]: appended(pageUuid),
		});

		const result = await append(writer, "## 追記\n\n決まったこと");

		expect(result).toEqual({ title: "定例メモ", url: pageUrl });
		expect(calls.map((call) => call.route)).toEqual([
			`GET pages/${pageUuid}`,
			`PATCH blocks/${pageUuid}/children`,
		]);
		expect(calls[1].body).toEqual({
			children: [
				originParagraph("agent が追記 · 依頼: alice-gh · "),
				{ type: "heading_2", heading_2: { rich_text: [text("追記")] } },
				paragraph("決まったこと"),
			],
		});
	});

	it("100 ブロックを超える本文は何回かに分けて足す", async () => {
		const { writer, calls } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => page(),
			[`PATCH blocks/${pageUuid}/children`]: appended(pageUuid),
		});
		const markdown = Array.from({ length: 150 }, (_, i) => `${i}`).join(
			"\n\n",
		);

		await append(writer, markdown);

		const appends = calls.filter((call) => call.route.startsWith("PATCH"));
		expect(
			appends.map((call) => (call.body?.children as unknown[]).length),
		).toEqual([100, 51]);
	});

	it("途中で失敗したら、途中まで足したことをリンク付きで返す", async () => {
		let n = 0;
		const { writer } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => page(),
			[`PATCH blocks/${pageUuid}/children`]: (body) =>
				++n === 1
					? appended(pageUuid)(body)
					: notionError(429, "rate_limited"),
		});
		const markdown = Array.from({ length: 150 }, (_, i) => `${i}`).join(
			"\n\n",
		);

		expect(await rejection(append(writer, markdown))).toBe(
			`途中までしか追記できませんでした。途中までの内容がページに残っています: ${pageUrl}\nNotion の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください`,
		);
	});

	it("最初の書き込みで失敗したら、何も足していないので理由だけを返す", async () => {
		const { writer } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => page(),
			[`PATCH blocks/${pageUuid}/children`]: () =>
				notionError(403, "restricted_resource"),
		});

		expect(await rejection(append(writer, "本文"))).toBe(
			"Notion の integration にコンテンツを挿入する権限がありません。管理者に integration の「コンテンツを挿入」を有効にしてもらってください",
		);
	});

	it("データベース・共有されていないページ・ゴミ箱のページ・空の本文・ID の無いリンクは断る", async () => {
		const { writer: database, calls } = fakeNotion({
			[`GET databases/${pageUuid}`]: () => ({
				object: "database",
				id: pageUuid,
			}),
		});
		const { writer: unshared } = fakeNotion({});
		const { writer: trashed } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => page({ in_trash: true }),
		});

		expect(await rejection(append(database, "本文"))).toBe(
			"Notion のデータベースには追記できません。データベースの中のページのリンクを渡してください",
		);
		expect(calls.some((call) => call.route.startsWith("PATCH"))).toBe(false);
		expect(await rejection(append(unshared, "本文"))).toBe(
			"Notion の integration にそのページが共有されていません。ページの「接続」に agent を追加してください",
		);
		expect(await rejection(append(trashed, "本文"))).toBe(
			"その Notion のページはゴミ箱にあるため、追記できません。Notion で元に戻してからやり直してください",
		);
		expect(await rejection(append(trashed, " \n"))).toBe(
			"追記する内容が空です",
		);
		expect(
			await rejection(append(trashed, "本文", "https://www.notion.so/acme")),
		).toBe(
			"追記する Notion のページのリンク（「リンクをコピー」で取れるもの）を渡してください",
		);
	});

	it("英語のスレッドでは出所の行と理由を英語にする", async () => {
		const { writer, calls } = fakeNotion(
			{
				[`GET pages/${pageUuid}`]: () => page(),
				[`PATCH blocks/${pageUuid}/children`]: appended(pageUuid),
			},
			undefined,
			"en",
		);
		const { writer: unshared } = fakeNotion({}, undefined, "en");

		await append(writer, "Body");

		expect((calls[1].body?.children as unknown[])[0]).toEqual(
			originParagraph(
				"Added by agent · Requested by alice-gh · ",
				"Original thread",
			),
		);
		expect(await rejection(append(unshared, "Body"))).toBe(
			"The page isn't shared with the Notion integration. Add agent under the page's Connections",
		);
	});
});
