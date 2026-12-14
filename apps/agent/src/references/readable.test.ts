import { describe, expect, it } from "vitest";
import { readableReference } from "./readable";
import { ReferenceReadError, type ReferenceSnapshot } from "./types";

const snapshot = (
	contentType: string,
	body: string | Uint8Array,
): ReferenceSnapshot => ({
	title: "資料",
	url: "https://example.com/doc",
	contentType,
	body,
});

const text = (...runs: (string | Record<string, unknown>)[]) =>
	runs.map((run) =>
		typeof run === "string" ? { plain_text: run } : { ...run },
	);

const block = (
	type: string,
	data: Record<string, unknown>,
	children?: unknown[],
) => ({
	object: "block",
	id: `${type}-id`,
	type,
	[type]: data,
	...(children === undefined ? {} : { has_children: true, children }),
});

/** A PNG's signature and IHDR chunk with the given size, enough for its size to be read. */
function png(width: number, height: number): Uint8Array {
	const bytes = new Uint8Array(33);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const view = new DataView(bytes.buffer);
	view.setUint32(8, 13);
	bytes.set([0x49, 0x48, 0x44, 0x52], 12);
	view.setUint32(16, width);
	view.setUint32(20, height);
	return bytes;
}

describe("readableReference", () => {
	it("Notion のページを Markdown にする", () => {
		const body = JSON.stringify({
			page: { object: "page", id: "p" },
			truncated: false,
			blocks: [
				block("heading_1", { rich_text: text("概要") }),
				block("paragraph", {
					rich_text: text(
						"詳しくは ",
						{ plain_text: "仕様", href: "https://example.com/spec" },
						" を見る。",
						{ plain_text: "必須", annotations: { bold: true } },
					),
				}),
				block("bulleted_list_item", { rich_text: text("親") }, [
					block("bulleted_list_item", { rich_text: text("子") }),
				]),
				block("numbered_list_item", { rich_text: text("一") }),
				block("numbered_list_item", { rich_text: text("二") }),
				block("to_do", { rich_text: text("済み"), checked: true }),
				block("quote", { rich_text: text("一行目\n二行目") }),
				block("code", { rich_text: text("const a = 1;"), language: "ts" }),
				block("divider", {}),
				block("table", { table_width: 2 }, [
					block("table_row", { cells: [text("項目"), text("値")] }),
					block("table_row", { cells: [text("a|b"), text("1")] }),
				]),
				block("image", {
					caption: text("画面"),
					file: { url: "https://files.example/a.png" },
				}),
				block("child_page", { title: "子ページ" }),
			],
		});

		expect(readableReference(snapshot("application/json", body), "ja")).toEqual(
			{
				kind: "text",
				truncated: false,
				text: [
					"# 概要",
					"詳しくは [仕様](https://example.com/spec) を見る。**必須**",
					"- 親",
					"  - 子",
					"1. 一",
					"2. 二",
					"- [x] 済み",
					"> 一行目",
					"> 二行目",
					"```ts",
					"const a = 1;",
					"```",
					"---",
					"| 項目 | 値 |",
					"| --- | --- |",
					"| a\\|b | 1 |",
					"[画面](https://files.example/a.png)",
					"- 子ページ",
				].join("\n"),
			},
		);
	});

	it("Notion の読み取りで切れたページは切れたと返す", () => {
		const body = JSON.stringify({
			page: { object: "page", id: "p" },
			blocks: [block("paragraph", { rich_text: text("本文") })],
			truncated: true,
		});

		expect(
			readableReference(snapshot("application/json", body), "ja"),
		).toEqual({ kind: "text", text: "本文", truncated: true });
	});

	it("Notion のデータベースを、タイトルの列を先にした表にする", () => {
		const body = JSON.stringify({
			database: {
				object: "database",
				id: "d",
				properties: {
					状態: { type: "status" },
					名前: { type: "title" },
					期日: { type: "date" },
				},
			},
			rows: [
				{
					object: "page",
					id: "r1",
					properties: {
						名前: { type: "title", title: text("ログイン") },
						状態: { type: "status", status: { name: "完了" } },
						期日: {
							type: "date",
							date: { start: "2026-12-01", end: "2026-12-03" },
						},
					},
				},
			],
			truncated: false,
		});

		expect(
			readableReference(snapshot("application/json", body), "ja"),
		).toEqual({
			kind: "text",
			truncated: false,
			text: [
				"| 名前 | 状態 | 期日 |",
				"| --- | --- | --- |",
				"| ログイン | 完了 | 2026-12-01 → 2026-12-03 |",
			].join("\n"),
		});
	});

	it("スプレッドシートをシートごとのセルの値にする", () => {
		const body = JSON.stringify({
			title: "売上",
			sheets: [
				{
					title: "1月",
					values: [
						["日付", "金額"],
						["1/1", 100],
					],
				},
				{ title: "空", values: [] },
			],
		});

		expect(
			readableReference(snapshot("application/json", body), "ja"),
		).toEqual({
			kind: "text",
			truncated: false,
			text: "## 1月\n日付\t金額\n1/1\t100\n\n## 空",
		});
	});

	it("Markdown とほかの JSON はそのまま返す", () => {
		expect(readableReference(snapshot("text/markdown", "# 見出し"), "ja")).toEqual(
			{ kind: "text", text: "# 見出し", truncated: false },
		);
		const slack = JSON.stringify({ channel: { id: "C1" }, messages: [] });
		expect(
			readableReference(snapshot("application/json", slack), "ja"),
		).toEqual({ kind: "text", text: slack, truncated: false });
		expect(
			readableReference(
				snapshot(
					"text/plain; charset=utf-8",
					new TextEncoder().encode("メモ"),
				),
				"ja",
			),
		).toEqual({ kind: "text", text: "メモ", truncated: false });
	});

	it("上限を超える文は上限で切り、切ったと返す", () => {
		expect(
			readableReference(snapshot("text/markdown", "abcdef"), "ja", 4),
		).toEqual({ kind: "text", text: "abcd", truncated: true });
		expect(
			readableReference(snapshot("text/plain", "ab😀"), "ja", 3),
		).toEqual({ kind: "text", text: "ab", truncated: true });
	});

	it("PDF と画像はそのバイト列を返す", () => {
		const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
		expect(readableReference(snapshot("application/pdf", pdf), "ja")).toEqual({
			kind: "pdf",
			data: pdf,
		});
		const image = png(800, 600);
		expect(readableReference(snapshot("image/png", image), "ja")).toEqual({
			kind: "image",
			mediaType: "image/png",
			data: image,
		});
	});

	it("大きすぎる画像と読めない種類のファイルは理由を付けて断る", () => {
		expect(() =>
			readableReference(snapshot("image/png", png(9000, 100)), "ja"),
		).toThrow(
			new ReferenceReadError(
				"画像の縦か横が 8000 ピクセルを超えるため読めません。もっと小さいフレームのリンクを渡してください",
			),
		);
		expect(() =>
			readableReference(
				snapshot("image/jpeg", new Uint8Array(4 * 1024 * 1024)),
				"ja",
			),
		).toThrow(/5MB を超える/);
		expect(() =>
			readableReference(
				snapshot(
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
					new Uint8Array([1]),
				),
				"en",
			),
		).toThrow(
			"The content of this kind of file (application/vnd.openxmlformats-officedocument.wordprocessingml.document) can't be read",
		);
	});
});
