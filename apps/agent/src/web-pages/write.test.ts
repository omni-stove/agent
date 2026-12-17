import { describe, expect, it } from "vitest";
import { newWebPageId, WEB_PAGE_ID } from "./store";
import { externalLoadIn } from "./write";

describe("externalLoadIn", () => {
	it("inline の style・script・data: の画像・ふつうのリンクは読み込みとしない", () => {
		expect(
			externalLoadIn(
				`<!DOCTYPE html><html><head><style>.a{background:url("data:image/png;base64,AA")}</style></head>
				<body><a href="https://example.com/doc">資料</a><img src="data:image/png;base64,AA" alt="">
				<script>document.querySelector("a").addEventListener("click", () => {});</script></body></html>`,
			),
		).toBeNull();
	});

	it("svg のあるページで title の文に fetch などの語があっても読み込みとしない", () => {
		expect(
			externalLoadIn(
				"<title>WebSocket 移行の進捗</title><svg><title>fetch の回数</title><rect/></svg>",
			),
		).toBeNull();
	});

	it.each([
		'<script src="https://cdn.example.com/x.js"></script>',
		'<link rel="stylesheet" href="https://example.com/a.css">',
		"<img src=//example.com/a.png>",
		"<style>body{background:url(https://example.com/a.png)}</style>",
		'<style>@import "https://example.com/a.css";</style>',
		'<iframe srcdoc="x"></iframe>',
		"<script>fetch('https://example.com/track')</script>",
		"<!-- <script> --><img src=https://example.com/a.png><!-- </script> -->",
		"<p <script><img src=https://example.com/a.png></script>",
		"<svg><![CDATA[<!--]]><img src=https://example.com/a.png></svg>",
		'<script><!--<script></script><p title="</script><img src=https://example.com/a.png>">',
		"<svg><style><script>fetch('https://example.com/t')</script></style></svg>",
		"<svg><title><style>*{background:url(https://example.com/x.png)}</style></title></svg>",
	])("%s を読み込みとする", (html) => {
		expect(externalLoadIn(html)).not.toBeNull();
	});
});

describe("newWebPageId", () => {
	it("128 bit を超える乱数を URL に使える文字で返す", () => {
		const id = newWebPageId();
		expect(id).toMatch(WEB_PAGE_ID);
		expect(id).toHaveLength(24);
		expect(newWebPageId()).not.toBe(id);
	});
});
