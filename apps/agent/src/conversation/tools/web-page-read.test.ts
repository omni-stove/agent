import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "../../types";
import { type PageReader, WebPageError } from "../../web/page-reader";
import { ToolError, toolErrorMessage } from "../errors";
import { PageSources } from "./web-page-read";
import { webSearchTool } from "./web-search";

const PAGE = "https://example.com/news";
const PDF = "https://example.com/report.pdf";

const context = {
	locale: "ja",
	timeZone: "Asia/Tokyo",
} as unknown as ToolContext;

function setup(read: PageReader["read"]) {
	const sources = new PageSources();
	sources.add(`これを読んで ${PAGE} と ${PDF}`);
	const reader = { read: vi.fn(read) };
	return {
		reader,
		tool: webSearchTool({
			messages: { create: vi.fn() },
			onResponse: () => {},
			pages: { reader, sources, blockedHosts: [] },
		}),
	};
}

/** What the conversation does with the {@link ToolError} `promise` rejects with. */
async function told(promise: Promise<unknown>) {
	const error = await promise.catch((thrown: unknown) => thrown);
	expect(error).toBeInstanceOf(ToolError);
	return toolErrorMessage(error, "ja");
}

describe("web_search の operation: read", () => {
	it("投稿に無いリンクは読まず、モデルに返す", async () => {
		const { tool, reader } = setup(async () => {
			throw new Error("not read");
		});

		expect(
			await told(
				tool.run(
					{ operation: "read", url: "https://example.com/other" },
					context,
				),
			),
		).toEqual({
			message:
				"投稿や検索結果に出ていないリンクは読めません。読みたいページのリンクを貼ってください",
			expected: true,
			final: false,
		});
		expect(reader.read).not.toHaveBeenCalled();
	});

	it("リンクが空なら読まず、モデルに返す", async () => {
		const { tool, reader } = setup(async () => {
			throw new Error("not read");
		});

		expect(
			await told(tool.run({ operation: "read", url: "  " }, context)),
		).toEqual({
			message: "ページのリンクが空です",
			expected: true,
			final: false,
		});
		expect(reader.read).not.toHaveBeenCalled();
	});

	it("ページを読めなければ、理由をそのまま投稿させる", async () => {
		const { tool } = setup(async () => {
			throw new WebPageError("ページが見つかりませんでした（HTTP 404）");
		});

		expect(
			await told(tool.run({ operation: "read", url: PAGE }, context)),
		).toEqual({
			message: "ページが見つかりませんでした（HTTP 404）",
			expected: true,
			final: true,
		});
	});

	it("PDF はそのまま document のブロックで返す", async () => {
		const { tool } = setup(async (url) => ({
			url,
			pdf: new Uint8Array([1, 2, 3]),
		}));

		expect(await tool.run({ operation: "read", url: PDF }, context)).toEqual({
			url: PDF,
			resultBlocks: [
				{ type: "text", text: JSON.stringify({ url: PDF }) },
				{
					type: "document",
					title: PDF,
					source: {
						type: "base64",
						media_type: "application/pdf",
						data: Buffer.from([1, 2, 3]).toString("base64"),
					},
				},
			],
		});
	});

	it("このやり取りで読んだ PDF が多すぎれば、理由をそのまま投稿させる", async () => {
		const { tool } = setup(async (url) => ({
			url,
			pdf: new Uint8Array(11 * 1024 * 1024),
		}));
		await tool.run({ operation: "read", url: PDF }, context);

		expect(
			await told(tool.run({ operation: "read", url: PDF }, context)),
		).toEqual({
			message:
				"このやり取りで読んだ PDF の合計が 20 MB を超えるため、この PDF は読めません",
			expected: true,
			final: true,
		});
	});
});
