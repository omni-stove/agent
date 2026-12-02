import { describe, expect, it, vi } from "vitest";
import type { Locale } from "../i18n/locale";
import type { ChatUser } from "../types";
import { NotionReferenceReader, parseNotionUrl } from "./notion";
import { ReferenceReadError } from "./types";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const pageId = "0123456789abcdef0123456789abcdef";
const pageUuid = "01234567-89ab-cdef-0123-456789abcdef";
const pageUrl = `https://www.notion.so/acme/Spec-${pageId}`;

type Handler = (
	query: URLSearchParams,
	body: Record<string, unknown> | undefined,
) => unknown;

interface Call {
	route: string;
	query: URLSearchParams;
	body?: unknown;
}

/**
 * A Notion API that answers `METHOD path` (without `/v1/` and the query) with its handler and records the
 * calls. A handler's `{ object: "error", status }` is sent with that status.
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
		calls.push({ route, query: url.searchParams, body });
		const headers = new Headers(init?.headers);
		expect(headers.get("Authorization")).toBe("Bearer ntn_test");
		expect(headers.get("Notion-Version")).toBe("2022-06-28");
		const handler = handlers[route];
		const answer =
			handler === undefined
				? notionError(404, "object_not_found")
				: handler(url.searchParams, body);
		if (answer instanceof Response) {
			return answer;
		}
		const status =
			(answer as { object?: string }).object === "error"
				? (answer as { status: number }).status
				: 200;
		return Response.json(answer, { status });
	}) as typeof fetch;
	return {
		calls,
		reader: new NotionReferenceReader({
			token,
			fetch: fetcher,
			locale: () => locale,
		}),
	};
}

function notionError(status: number, code: string) {
	return { object: "error", status, code, message: `${code} message` };
}

function page(id: string, title: string) {
	return {
		object: "page",
		id,
		properties: {
			Name: { id: "title", type: "title", title: [{ plain_text: title }] },
		},
	};
}

function block(id: string, hasChildren = false, type = "paragraph") {
	return { object: "block", id, type, has_children: hasChildren };
}

function list(results: unknown[], nextCursor: string | null = null) {
	return {
		object: "list",
		results,
		has_more: nextCursor !== null,
		next_cursor: nextCursor,
	};
}

describe("parseNotionUrl", () => {
	it.each([
		[pageUrl, pageUuid],
		[
			`https://www.notion.so/${pageId}?v=ffffffffffffffffffffffffffffffff`,
			pageUuid,
		],
		[`https://www.notion.so/acme/Spec-${pageUuid}/`, pageUuid],
		[`https://acme.notion.site/Spec-${pageId.toUpperCase()}`, pageUuid],
		[
			`https://www.notion.so/acme/Board-ffffffffffffffffffffffffffffffff?p=${pageId}&pm=s`,
			pageUuid,
		],
	])("%s → %s", (url, expected) => {
		expect(parseNotionUrl(url, "ja")).toBe(expected);
	});

	it.each([
		"https://www.notion.so/acme",
		"https://www.notion.so/acme/Spec-0123",
		`http://www.notion.so/acme/Spec-${pageId}`,
		`https://notion.example.com/Spec-${pageId}`,
		"not a url",
	])("ID の付いた Notion のリンクでなければ断る: %s", (url) => {
		expect(() => parseNotionUrl(url, "ja")).toThrow(ReferenceReadError);
	});
});

describe("NotionReferenceReader.handles", () => {
	const { reader } = fakeNotion({});

	it.each([
		[pageUrl, true],
		["https://www.notion.so/acme", true],
		[`https://acme.notion.site/Spec-${pageId}`, true],
		[`http://www.notion.so/Spec-${pageId}`, false],
		[`https://notion.site.example.com/Spec-${pageId}`, false],
		["https://acme.slack.com/archives/C0SPEC/p1700000000000200", false],
	])("%s → %s", (url, expected) => {
		expect(reader.handles(new URL(url))).toBe(expected);
	});
});

describe("NotionReferenceReader", () => {
	it("ページと入れ子のブロックを全ページ読み、Notion の JSON のまま返す", async () => {
		const { reader, calls } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => page(pageUuid, "通知の仕様"),
			[`GET blocks/${pageUuid}/children`]: (query) =>
				query.get("start_cursor") === null
					? list([block("b1", true), block("b2")], "page2")
					: list([block("b3"), block("sub", true, "child_page")]),
			"GET blocks/b1/children": () => list([block("b1-1", true)]),
			"GET blocks/b1-1/children": () => list([block("b1-1-1")]),
		});

		const snapshot = await reader.read(` ${pageUrl} `, alice);

		expect(snapshot).toMatchObject({
			title: "Notion: 通知の仕様",
			url: pageUrl,
			contentType: "application/json",
		});
		expect(JSON.parse(snapshot.body as string)).toEqual({
			page: page(pageUuid, "通知の仕様"),
			blocks: [
				{
					...block("b1", true),
					children: [{ ...block("b1-1", true), children: [block("b1-1-1")] }],
				},
				block("b2"),
				block("b3"),
				block("sub", true, "child_page"),
			],
			truncated: false,
		});
		expect(calls.map((call) => call.route)).toEqual([
			`GET pages/${pageUuid}`,
			`GET blocks/${pageUuid}/children`,
			"GET blocks/b1/children",
			"GET blocks/b1-1/children",
			`GET blocks/${pageUuid}/children`,
		]);
		expect(calls[4]?.query.get("start_cursor")).toBe("page2");
	});

	it("ブロックは 2000 個で打ち切り、truncated を付ける", async () => {
		let next = 0;
		const { reader, calls } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => page(pageUuid, "長いページ"),
			[`GET blocks/${pageUuid}/children`]: () =>
				list(
					Array.from({ length: 100 }, () => block(`b${next++}`)),
					"more",
				),
		});

		const snapshot = await reader.read(pageUrl, alice);

		const body = JSON.parse(snapshot.body as string);
		expect(body.blocks).toHaveLength(2000);
		expect(body.blocks.at(-1)).toEqual(block("b1999"));
		expect(body.truncated).toBe(true);
		expect(calls).toHaveLength(1 + 20);
	});

	it("database を指すリンクなら、スキーマと行を全ページ返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const database = {
			object: "database",
			id: pageUuid,
			title: [{ plain_text: "タスク" }],
			properties: { Name: { type: "title", title: {} } },
		};
		const { reader, calls } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => notionError(400, "validation_error"),
			[`GET databases/${pageUuid}`]: () => database,
			[`POST databases/${pageUuid}/query`]: (_query, body) =>
				body?.start_cursor === undefined
					? list([page("r1", "行1")], "rows2")
					: list([page("r2", "行2")]),
		});

		const snapshot = await reader.read(pageUrl, alice);

		expect(snapshot.title).toBe("Notion: タスク");
		expect(JSON.parse(snapshot.body as string)).toEqual({
			database,
			rows: [page("r1", "行1"), page("r2", "行2")],
			truncated: false,
		});
		expect(calls.slice(2).map((call) => call.body)).toEqual([
			{ page_size: 100 },
			{ page_size: 100, start_cursor: "rows2" },
		]);
	});

	it("/v1/pages で見つからなくても /v1/databases で取れれば database として読む", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeNotion({
			[`GET databases/${pageUuid}`]: () => ({
				object: "database",
				id: pageUuid,
				title: [],
				properties: {},
			}),
			[`POST databases/${pageUuid}/query`]: () => list([]),
		});

		await expect(reader.read(pageUrl, alice)).resolves.toMatchObject({
			title: "Notion: 無題",
		});
	});

	it("database の行は 500 行で打ち切り、truncated を付ける", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		let next = 0;
		const { reader } = fakeNotion({
			[`GET databases/${pageUuid}`]: () => ({
				object: "database",
				id: pageUuid,
				title: [{ plain_text: "ログ" }],
				properties: {},
			}),
			[`POST databases/${pageUuid}/query`]: () =>
				list(
					Array.from({ length: 100 }, () => page(`r${next++}`, "")),
					"more",
				),
		});

		const body = JSON.parse((await reader.read(pageUrl, alice)).body as string);

		expect(body.rows).toHaveLength(500);
		expect(body.truncated).toBe(true);
	});

	it("integration に共有されていなければ、「接続」に agent を追加するよう伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader, calls } = fakeNotion({});

		await expect(reader.read(pageUrl, alice)).rejects.toThrow(
			new ReferenceReadError(
				"Notion の integration にこのページが共有されていません。ページの「接続」に agent を追加してください",
			),
		);
		expect(calls.map((call) => call.route)).toEqual([
			`GET pages/${pageUuid}`,
			`GET databases/${pageUuid}`,
		]);
	});

	it("token が通らなければ、共有されていないものとして伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => notionError(401, "unauthorized"),
		});

		await expect(reader.read(pageUrl, alice)).rejects.toThrow(
			"Notion の integration にこのページが共有されていません",
		);
	});

	it("ブロックを読む途中で呼び出し回数の上限に達したら、しばらく待つよう伝える", async () => {
		const { reader } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => page(pageUuid, "仕様"),
			[`GET blocks/${pageUuid}/children`]: () =>
				new Response(JSON.stringify(notionError(429, "rate_limited")), {
					status: 429,
					headers: { "Retry-After": "1" },
				}),
		});

		await expect(reader.read(pageUrl, alice)).rejects.toThrow(
			new ReferenceReadError(
				"Notion の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
			),
		);
	});

	it.each([undefined, ""])(
		"NOTION_TOKEN が %j なら handles はしたまま、読むときにまだ設定されていないと伝える",
		async (token) => {
			const { reader, calls } = fakeNotion({}, { token });

			expect(reader.handles(new URL(pageUrl))).toBe(true);
			await expect(reader.read(pageUrl, alice)).rejects.toThrow(
				new ReferenceReadError("Notion はまだ設定されていません"),
			);
			expect(calls).toHaveLength(0);
		},
	);

	it("Notion が 5xx を返したら、しばらくしてからやり直すよう伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeNotion({
			[`GET pages/${pageUuid}`]: () => notionError(503, "service_unavailable"),
		});

		await expect(reader.read(pageUrl, alice)).rejects.toThrow(
			"Notion の API が応答しませんでした（503）",
		);
	});

	it("英語のスレッドでは、題名のない database を Untitled とし、理由を英語で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeNotion(
			{
				[`GET databases/${pageUuid}`]: () => ({
					object: "database",
					id: pageUuid,
					title: [],
					properties: {},
				}),
				[`POST databases/${pageUuid}/query`]: () => list([]),
			},
			undefined,
			"en",
		);
		const { reader: unshared } = fakeNotion({}, undefined, "en");
		const { reader: unavailable } = fakeNotion(
			{
				[`GET pages/${pageUuid}`]: () =>
					notionError(503, "service_unavailable"),
			},
			undefined,
			"en",
		);

		await expect(reader.read(pageUrl, alice)).resolves.toMatchObject({
			title: "Notion: Untitled",
		});
		await expect(unshared.read(pageUrl, alice)).rejects.toThrow(
			new ReferenceReadError(
				"This page isn't shared with the Notion integration. Add agent under the page's Connections",
			),
		);
		await expect(unavailable.read(pageUrl, alice)).rejects.toThrow(
			new ReferenceReadError(
				"The Notion API didn't respond (503). Try again in a while",
			),
		);
		expect(() =>
			parseNotionUrl("https://www.notion.so/acme", "en"),
		).toThrow(
			new ReferenceReadError(
				'Pass the link to a Notion page (the one "Copy link" on the page gives)',
			),
		);
	});
});
