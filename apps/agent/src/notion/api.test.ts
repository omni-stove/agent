import { describe, expect, it, vi } from "vitest";
import {
	isNotionUrl,
	NOTION_API,
	NOTION_VERSION,
	NotionApi,
	NotionApiError,
	NotionInvalidResponseError,
	NotionUnreachableError,
	notionIdFromUrl,
} from "./api";

const pageId = "0123456789abcdef0123456789abcdef";
const pageUuid = "01234567-89ab-cdef-0123-456789abcdef";

/** A `fetch` that answers every request with `answer()` and records what was sent. */
function fakeFetch(answer: () => Response | Promise<Response>) {
	const calls: { url: string; init: RequestInit | undefined }[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push({ url: String(input), init });
		return answer();
	}) as typeof fetch;
	return { calls, api: new NotionApi({ token: "ntn_test", fetch: fetcher }) };
}

describe("NotionApi.call", () => {
	it.each(["GET", "POST", "PATCH"] as const)(
		"%s を token と Notion-Version を付けて送り、JSON を返す",
		async (method) => {
			const { api, calls } = fakeFetch(() =>
				Response.json({ object: "page", id: pageUuid }),
			);
			const body = method === "GET" ? undefined : { archived: false };

			await expect(
				api.call(method, `pages/${pageUuid}`, body),
			).resolves.toEqual({
				object: "page",
				id: pageUuid,
			});
			expect(calls).toHaveLength(1);
			expect(calls[0].url).toBe(`${NOTION_API}pages/${pageUuid}`);
			expect(calls[0].init?.method).toBe(method);
			const headers = new Headers(calls[0].init?.headers);
			expect(headers.get("Authorization")).toBe("Bearer ntn_test");
			expect(headers.get("Notion-Version")).toBe(NOTION_VERSION);
			expect(headers.get("Content-Type")).toBe("application/json");
			expect(calls[0].init?.body).toBe(
				body === undefined ? undefined : JSON.stringify(body),
			);
		},
	);

	it("Notion のエラーオブジェクトは status と code を持つ NotionApiError にする", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { api } = fakeFetch(() =>
			Response.json(
				{
					object: "error",
					status: 404,
					code: "object_not_found",
					message: "Could not find page",
				},
				{ status: 404 },
			),
		);

		const error = await api.call("GET", "pages/x").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NotionApiError);
		expect(error).toMatchObject({
			status: 404,
			code: "object_not_found",
			message: "Could not find page",
		});
	});

	it("code の無いエラーは unknown_error にする", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { api } = fakeFetch(() => Response.json({}, { status: 400 }));

		await expect(api.call("POST", "pages", {})).rejects.toMatchObject({
			name: "NotionApiError",
			status: 400,
			code: "unknown_error",
		});
	});

	it("429 は本文が JSON でなくても rate_limited の NotionApiError にする", async () => {
		const { api } = fakeFetch(
			() => new Response("Too Many Requests", { status: 429 }),
		);

		await expect(api.call("GET", "pages/x")).rejects.toMatchObject({
			name: "NotionApiError",
			status: 429,
			code: "rate_limited",
		});
	});

	it("接続できなければ NotionUnreachableError にする", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const cause = new TypeError("network down");
		const api = new NotionApi({
			token: "ntn_test",
			fetch: (async () => {
				throw cause;
			}) as typeof fetch,
		});

		const error = await api.call("GET", "pages/x").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NotionUnreachableError);
		expect((error as Error).cause).toBe(cause);
	});

	it("JSON で返らなければ status を持つ NotionInvalidResponseError にする", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { api } = fakeFetch(
			() => new Response("<html>Bad Gateway</html>", { status: 502 }),
		);

		const error = await api.call("GET", "pages/x").catch((e: unknown) => e);
		expect(error).toBeInstanceOf(NotionInvalidResponseError);
		expect(error).toMatchObject({ status: 502 });
	});
});

describe("isNotionUrl", () => {
	it.each([
		["https://www.notion.so/acme", true],
		["https://notion.so/acme", true],
		["https://acme.notion.site/Spec", true],
		["http://www.notion.so/acme", false],
		["https://notion.site.example.com/Spec", false],
		["https://example.com/www.notion.so", false],
	])("%s → %s", (url, expected) => {
		expect(isNotionUrl(new URL(url))).toBe(expected);
	});
});

describe("notionIdFromUrl", () => {
	it.each([
		[`https://www.notion.so/acme/Spec-${pageId}`, pageUuid],
		[`https://www.notion.so/acme/Spec-${pageUuid}/`, pageUuid],
		[`https://acme.notion.site/Spec-${pageId.toUpperCase()}`, pageUuid],
		[
			`https://www.notion.so/acme/Board-ffffffffffffffffffffffffffffffff?p=${pageId}&pm=s`,
			pageUuid,
		],
		[
			`https://www.notion.so/acme/Spec-${pageId}?p=not-an-id`,
			pageUuid,
		],
	])("%s → %s", (url, expected) => {
		expect(notionIdFromUrl(new URL(url))).toBe(expected);
	});

	it.each([
		"https://www.notion.so/acme",
		"https://www.notion.so/acme/Spec-0123",
		`http://www.notion.so/acme/Spec-${pageId}`,
		`https://notion.example.com/Spec-${pageId}`,
	])("ID の付いた Notion のリンクでなければ null: %s", (url) => {
		expect(notionIdFromUrl(new URL(url))).toBeNull();
	});
});
