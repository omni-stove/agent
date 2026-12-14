import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../documents/markdown";
import { appendRequests, documentEnd } from "./docs-append";

type Request = Record<string, Record<string, unknown>>;

const append = (markdown: string, endIndex = 10, lastParagraphEmpty = false) =>
	appendRequests(parseMarkdown(markdown), {
		endIndex,
		lastParagraphEmpty,
	}) as Request[];

const ofKind = (requests: Request[], kind: string) =>
	requests.filter((request) => kind in request).map((request) => request[kind]);

describe("documentEnd", () => {
	it("本文の最後の段落の終わりと、それが空かを返す", () => {
		expect(
			documentEnd({
				body: {
					content: [{ endIndex: 1 }, { startIndex: 1, endIndex: 12 }],
				},
			}),
		).toEqual({ endIndex: 12, lastParagraphEmpty: false });
		expect(
			documentEnd({
				body: { content: [{ endIndex: 1 }, { startIndex: 1, endIndex: 2 }] },
			}),
		).toEqual({ endIndex: 2, lastParagraphEmpty: true });
		expect(documentEnd({})).toBe(null);
	});
});

describe("appendRequests", () => {
	it("最後の改行の前に改行と本文を入れ、足した範囲の段落・箇条書き・文字の書式を戻してから書式を付ける", () => {
		const requests = append("本文");

		expect(requests.slice(0, 4)).toEqual([
			{ insertText: { location: { index: 9 }, text: "\n本文" } },
			{
				updateParagraphStyle: {
					range: { startIndex: 10, endIndex: 13 },
					paragraphStyle: { namedStyleType: "NORMAL_TEXT" },
					fields: "namedStyleType,indentStart,indentFirstLine",
				},
			},
			{ deleteParagraphBullets: { range: { startIndex: 10, endIndex: 13 } } },
			{
				updateTextStyle: {
					range: { startIndex: 10, endIndex: 12 },
					textStyle: {},
					fields:
						"bold,italic,strikethrough,underline,link,weightedFontFamily,backgroundColor,foregroundColor",
				},
			},
		]);
		expect(requests).toHaveLength(4);
	});

	it("最後の段落が空なら、その段落から書き始める", () => {
		const [insert] = append("本文", 2, true);

		expect(insert).toEqual({
			insertText: { location: { index: 1 }, text: "本文" },
		});
	});

	it("入れ子のリストはタブで深さを伝え、箇条書きは後ろのリストから作る", () => {
		const requests = append("- 親\n  - 子\n\n間\n\n1. 一\n2. 二");
		const [insert] = ofKind(requests, "insertText");

		expect(insert.text).toBe("\n親\n\t子\n間\n一\n二");
		expect(ofKind(requests, "createParagraphBullets")).toEqual([
			{
				range: { startIndex: 17, endIndex: 21 },
				bulletPreset: "NUMBERED_DECIMAL_ALPHA_ROMAN",
			},
			{
				range: { startIndex: 10, endIndex: 15 },
				bulletPreset: "BULLET_DISC_CIRCLE_SQUARE",
			},
		]);
	});

	it("子の文字の書式はタブの後ろから数える", () => {
		const requests = append("- 親\n  - **子**");

		expect(ofKind(requests, "updateTextStyle").at(-1)).toEqual({
			range: { startIndex: 13, endIndex: 14 },
			textStyle: { bold: true },
			fields: "bold",
		});
	});

	it("見出し・コード・引用・チェックボックス・表・区切り線を段落にする", () => {
		const requests = append(
			[
				"### 見出し",
				"",
				"```",
				"a = 1",
				"```",
				"",
				"> 引用",
				"",
				"- [x] 済み",
				"",
				"| 名前 | 数 |",
				"| --- | --- |",
				"| a | 1 |",
				"",
				"---",
			].join("\n"),
		);
		const [insert] = ofKind(requests, "insertText");

		expect(insert.text).toBe(
			"\n見出し\na = 1\n引用\n☑ 済み\n名前 | 数\na | 1\n――――――――――",
		);
		const paragraphStyles = ofKind(requests, "updateParagraphStyle").slice(1);
		expect(paragraphStyles).toEqual([
			{
				range: { startIndex: 10, endIndex: 14 },
				paragraphStyle: { namedStyleType: "HEADING_3" },
				fields: "namedStyleType",
			},
			{
				range: { startIndex: 20, endIndex: 23 },
				paragraphStyle: {
					indentStart: { magnitude: 36, unit: "PT" },
					indentFirstLine: { magnitude: 36, unit: "PT" },
				},
				fields: "indentStart,indentFirstLine",
			},
		]);
		const textStyles = ofKind(requests, "updateTextStyle").slice(1);
		expect(textStyles).toEqual([
			{
				range: { startIndex: 14, endIndex: 19 },
				textStyle: { weightedFontFamily: { fontFamily: "Roboto Mono" } },
				fields: "weightedFontFamily",
			},
			{
				range: { startIndex: 28, endIndex: 30 },
				textStyle: { bold: true },
				fields: "bold",
			},
			{
				range: { startIndex: 30, endIndex: 33 },
				textStyle: { bold: true },
				fields: "bold",
			},
			{
				range: { startIndex: 33, endIndex: 34 },
				textStyle: { bold: true },
				fields: "bold",
			},
		]);
	});

	it("段落の中の改行は別の段落にし、http・https・mailto 以外のリンクは文字だけにする", () => {
		const requests = append(
			"一行目\n[二行目](https://example.com) [相対](./x)",
		);
		const [insert] = ofKind(requests, "insertText");

		expect(insert.text).toBe("\n一行目\n二行目 相対");
		expect(ofKind(requests, "updateTextStyle").slice(1)).toEqual([
			{
				range: { startIndex: 14, endIndex: 17 },
				textStyle: { link: { url: "https://example.com" } },
				fields: "link",
			},
		]);
	});

	it("段落が無ければ何もしない", () => {
		expect(append("")).toEqual([]);
	});
});
