import { describe, expect, it } from "vitest";
import {
	type MarkdownBlock,
	type MarkdownInline,
	type MarkdownListItem,
	parseInline,
	parseMarkdown,
} from "./markdown";

const text = (value: string): MarkdownInline => ({ type: "text", text: value });

const paragraph = (value: string): MarkdownBlock => ({
	type: "paragraph",
	content: [text(value)],
});

const item = (
	value: string,
	children: MarkdownBlock[] = [],
	checked: boolean | null = null,
): MarkdownListItem => ({ checked, content: [text(value)], children });

const bullets = (...items: MarkdownListItem[]): MarkdownBlock => ({
	type: "list",
	ordered: false,
	start: 1,
	items,
});

const numbered = (start: number, ...items: MarkdownListItem[]) =>
	({ type: "list", ordered: true, start, items }) satisfies MarkdownBlock;

describe("parseMarkdown", () => {
	it("returns no blocks for blank input", () => {
		expect(parseMarkdown("")).toEqual([]);
		expect(parseMarkdown("\n  \n\t\n")).toEqual([]);
	});

	it("parses ATX headings and folds levels 4 to 6 into 3", () => {
		expect(
			parseMarkdown("# 一\n## 二 ##\n### 三\n#### 四\n###### 六"),
		).toEqual([
			{ type: "heading", level: 1, content: [text("一")] },
			{ type: "heading", level: 2, content: [text("二")] },
			{ type: "heading", level: 3, content: [text("三")] },
			{ type: "heading", level: 3, content: [text("四")] },
			{ type: "heading", level: 3, content: [text("六")] },
		]);
	});

	it("parses setext headings", () => {
		expect(parseMarkdown("タイトル\n===\n\n節\n---")).toEqual([
			{ type: "heading", level: 1, content: [text("タイトル")] },
			{ type: "heading", level: 2, content: [text("節")] },
		]);
	});

	it("joins the lines of a paragraph and splits paragraphs at blank lines", () => {
		expect(parseMarkdown("一行目\n  二行目  \n\n次の段落")).toEqual([
			paragraph("一行目\n二行目"),
			paragraph("次の段落"),
		]);
	});

	it("parses a bullet list whose bullet characters change", () => {
		expect(parseMarkdown("- a\n* b\n+ c")).toEqual([
			bullets(item("a"), item("b"), item("c")),
		]);
	});

	it("parses an ordered list with its starting number", () => {
		expect(parseMarkdown("3. 三\n4. 四\n\n5. 五")).toEqual([
			numbered(3, item("三"), item("四"), item("五")),
		]);
	});

	it("parses checkbox items", () => {
		expect(
			parseMarkdown("- [ ] 未着手\n- [x] 完了\n- [X] 完了も\n- 普通"),
		).toEqual([
			bullets(
				item("未着手", [], false),
				item("完了", [], true),
				item("完了も", [], true),
				item("普通"),
			),
		]);
	});

	it("nests lists by indentation", () => {
		expect(parseMarkdown("- a\n  - b\n    - c\n  - d\n- e")).toEqual([
			bullets(
				item("a", [bullets(item("b", [bullets(item("c"))]), item("d"))]),
				item("e"),
			),
		]);
	});

	it("nests a list under an ordered item indented short of its content", () => {
		expect(parseMarkdown("1. 手順\n  - 補足\n2. 次")).toEqual([
			numbered(1, item("手順", [bullets(item("補足"))]), item("次")),
		]);
	});

	it("nests an ordered list under a checkbox item", () => {
		expect(parseMarkdown("- [ ] 親\n   1. 子\n   2. 子2")).toEqual([
			bullets(
				item("親", [numbered(1, item("子"), item("子2"))], false),
			),
		]);
	});

	it("keeps an item's later paragraphs and code blocks as its children", () => {
		expect(
			parseMarkdown("- 説明\n\n  続き\n\n  ```sh\n  npm test\n  ```\n- 次"),
		).toEqual([
			bullets(
				item("説明", [
					paragraph("続き"),
					{ type: "code", language: "sh", text: "npm test" },
				]),
				item("次"),
			),
		]);
	});

	it("continues an item's text on a lazy unindented line", () => {
		expect(parseMarkdown("- 長い\n続き")).toEqual([
			bullets(item("長い\n続き")),
		]);
	});

	it("lets a bullet list but not an ordered list past 1 end a paragraph", () => {
		expect(parseMarkdown("次のとおり:\n- a")).toEqual([
			paragraph("次のとおり:"),
			bullets(item("a")),
		]);
		expect(parseMarkdown("西暦\n2024. 年")).toEqual([
			paragraph("西暦\n2024. 年"),
		]);
	});

	it("parses fenced code blocks with their language, verbatim", () => {
		expect(
			parseMarkdown(
				"```ts title=a.ts\nconst a = **1**;\n\n  return a;\n```\n\n~~~\n# not a heading\n~~~",
			),
		).toEqual([
			{
				type: "code",
				language: "ts",
				text: "const a = **1**;\n\n  return a;",
			},
			{ type: "code", language: null, text: "# not a heading" },
		]);
	});

	it("runs an unclosed fence to the end", () => {
		expect(parseMarkdown("````\n```\nstill code")).toEqual([
			{ type: "code", language: null, text: "```\nstill code" },
		]);
	});

	it("parses block quotes with blocks and lazy continuation lines", () => {
		expect(parseMarkdown("> 引用\n続き\n>\n> - 項目\n\n後")).toEqual([
			{
				type: "quote",
				children: [paragraph("引用\n続き"), bullets(item("項目"))],
			},
			paragraph("後"),
		]);
	});

	it("parses thematic breaks, which also end a paragraph", () => {
		expect(parseMarkdown("前\n***\n\n---\n\n_ _ _\n- - -")).toEqual([
			paragraph("前"),
			{ type: "divider" },
			{ type: "divider" },
			{ type: "divider" },
			{ type: "divider" },
		]);
	});

	it("parses pipe tables with alignment, escaped pipes and short rows", () => {
		expect(
			parseMarkdown(
				"| 名前 | 数 | 備考 | 他 |\n|:--|--:|:-:|---|\n| **a** | 1 | x \\| y | z |\n| b | 2\n\n後",
			),
		).toEqual([
			{
				type: "table",
				align: ["left", "right", "center", null],
				header: [[text("名前")], [text("数")], [text("備考")], [text("他")]],
				rows: [
					[
						[{ type: "bold", children: [text("a")] }],
						[text("1")],
						[text("x | y")],
						[text("z")],
					],
					[[text("b")], [text("2")], [], []],
				],
			},
			paragraph("後"),
		]);
	});

	it("parses a table without outer pipes that ends a paragraph", () => {
		expect(parseMarkdown("表:\na | b\n- | -\n1 | 2")).toEqual([
			paragraph("表:"),
			{
				type: "table",
				align: [null, null],
				header: [[text("a")], [text("b")]],
				rows: [[[text("1")], [text("2")]]],
			},
		]);
	});

	it("keeps pipe lines without a matching delimiter row as a paragraph", () => {
		expect(parseMarkdown("| a | b |\n|---|")).toEqual([
			paragraph("| a | b |\n|---|"),
		]);
	});

	it("keeps unsupported syntax as text in paragraphs", () => {
		expect(
			parseMarkdown(
				[
					'<div align="center">HTML</div>',
					"![図](https://example.com/a.png)",
					"[参照][ref]と脚注[^1]",
					"[ref]: https://example.com",
					"####### 七",
					"    インデントのコード",
					"$$x^2$$",
				].join("\n\n"),
			),
		).toEqual([
			paragraph('<div align="center">HTML</div>'),
			paragraph("![図](https://example.com/a.png)"),
			paragraph("[参照][ref]と脚注[^1]"),
			paragraph("[ref]: https://example.com"),
			paragraph("####### 七"),
			paragraph("インデントのコード"),
			paragraph("$$x^2$$"),
		]);
	});

	it("accepts CRLF line endings and tab indentation", () => {
		expect(parseMarkdown("- a\r\n\t- b\r\n")).toEqual([
			bullets(item("a", [bullets(item("b"))])),
		]);
	});
});

describe("parseInline", () => {
	it("parses bold, italic, strikethrough and code", () => {
		expect(
			parseInline("**太字** *斜体* __太字__ _斜体_ ~~取消~~ ~取消~ `a*b*`"),
		).toEqual([
			{ type: "bold", children: [text("太字")] },
			text(" "),
			{ type: "italic", children: [text("斜体")] },
			text(" "),
			{ type: "bold", children: [text("太字")] },
			text(" "),
			{ type: "italic", children: [text("斜体")] },
			text(" "),
			{ type: "strikethrough", children: [text("取消")] },
			text(" "),
			{ type: "strikethrough", children: [text("取消")] },
			text(" "),
			{ type: "code", text: "a*b*" },
		]);
	});

	it("nests emphasis", () => {
		expect(parseInline("***両方*** **太字の*斜体*と~~取消~~**")).toEqual([
			{
				type: "italic",
				children: [{ type: "bold", children: [text("両方")] }],
			},
			text(" "),
			{
				type: "bold",
				children: [
					text("太字の"),
					{ type: "italic", children: [text("斜体")] },
					text("と"),
					{ type: "strikethrough", children: [text("取消")] },
				],
			},
		]);
	});

	it("parses links with formatted labels, titles and parenthesized URLs", () => {
		expect(
			parseInline(
				'[**仕様**と`api`](https://example.com/a_(b) "題") <https://example.com/x> [角](<https://example.com/a b>)',
			),
		).toEqual([
			{
				type: "link",
				url: "https://example.com/a_(b)",
				children: [
					{ type: "bold", children: [text("仕様")] },
					text("と"),
					{ type: "code", text: "api" },
				],
			},
			text(" "),
			{
				type: "link",
				url: "https://example.com/x",
				children: [text("https://example.com/x")],
			},
			text(" "),
			{ type: "link", url: "https://example.com/a b", children: [text("角")] },
		]);
	});

	it("puts links inside emphasis", () => {
		expect(parseInline("**[a](https://example.com)を見る**")).toEqual([
			{
				type: "bold",
				children: [
					{ type: "link", url: "https://example.com", children: [text("a")] },
					text("を見る"),
				],
			},
		]);
	});

	it("emphasizes Japanese next to CJK punctuation without spaces", () => {
		expect(parseInline("これは**「重要」**です。")).toEqual([
			text("これは"),
			{ type: "bold", children: [text("「重要」")] },
			text("です。"),
		]);
	});

	it("keeps unpaired, intraword and spaced delimiters as text", () => {
		const source = "**閉じない 2 * 3 * 4 snake_case_name ~~~三本~~~";
		expect(parseInline(source)).toEqual([text(source)]);
	});

	it("unescapes backslash escapes and keeps code spans verbatim", () => {
		expect(parseInline("\\*not\\* `` a `b` `` `\\*`")).toEqual([
			text("*not* "),
			{ type: "code", text: "a `b`" },
			text(" "),
			{ type: "code", text: "\\*" },
		]);
	});

	it("keeps an unclosed code span and incomplete links as text", () => {
		const source = "`open [label] [empty]() [a](b";
		expect(parseInline(source)).toEqual([text(source)]);
	});
});
