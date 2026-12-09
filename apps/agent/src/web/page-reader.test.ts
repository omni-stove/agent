import { describe, expect, it, vi } from "vitest";
import type { Locale } from "../i18n/locale";
import { htmlText } from "./html-text";
import {
	MAX_PDF_BYTES,
	MAX_TEXT_LENGTH,
	PAGE_READER_USER_AGENT,
	type WebPage,
	WebPageError,
	WebPageReader,
} from "./page-reader";

async function readText(reader: WebPageReader, url: string): Promise<WebPage> {
	const page = await reader.read(url);
	if ("pdf" in page) {
		throw new Error(`${url} was read as a PDF`);
	}
	return page;
}

const PDF_HEAD = new TextEncoder().encode("%PDF-1.7\n");

function pdfOfSize(size: number): Uint8Array {
	const bytes = new Uint8Array(size);
	bytes.set(PDF_HEAD);
	return bytes;
}

function respond(
	body: BodyInit | null,
	init: { status?: number; headers?: Record<string, string> } = {},
): Response {
	return new Response(body, {
		status: init.status ?? 200,
		headers: init.headers ?? { "Content-Type": "text/html; charset=utf-8" },
	});
}

function readerFor(...responses: Response[]) {
	return localizedReaderFor("ja", ...responses);
}

function localizedReaderFor(locale: Locale, ...responses: Response[]) {
	const requests: { url: string; init: RequestInit | undefined }[] = [];
	const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push({ url: String(input), init });
		const next = responses.shift();
		if (next === undefined) {
			throw new Error("no response left");
		}
		return next;
	});
	return {
		reader: new WebPageReader({ fetch, locale: () => locale }),
		requests,
	};
}

describe("htmlText", () => {
	it("タイトルと本文を取り、script・style・nav・footer を落とす", () => {
		const page =
			htmlText(`<!doctype html><html><head><title>記事 &amp; お知らせ</title>
			<style>p { color: red }</style></head><body>
			<nav><a href="/">ホーム</a></nav>
			<h1>見出し</h1><p>一行目<br>二行目</p>
			<ul><li>項目A</li><li>項目B</li></ul>
			<script>alert("x")</script>
			<footer>© example</footer></body></html>`);

		expect(page.title).toBe("記事 & お知らせ");
		expect(page.text).toBe("見出し\n一行目\n二行目\n- 項目A\n- 項目B");
	});

	it("main があればその中だけを取る", () => {
		const page = htmlText(
			"<body><div>広告</div><main><p>本文</p></main><div>関連記事</div></body>",
		);
		expect(page.text).toBe("本文");
	});

	it("数値の文字参照を戻す", () => {
		expect(htmlText("<p>&#x3042;&#12354;&nbsp;x</p>").text).toBe("ああ x");
	});
});

describe("WebPageReader", () => {
	it("エージェントだと名乗って取り、HTML の本文を返す", async () => {
		const { reader, requests } = readerFor(
			respond("<title>T</title><p>本文</p>"),
		);
		const page = await reader.read("https://example.com/a");

		expect(page).toEqual({
			url: "https://example.com/a",
			title: "T",
			text: "本文",
			truncated: false,
		});
		expect(new Headers(requests[0]?.init?.headers).get("User-Agent")).toBe(
			PAGE_READER_USER_AGENT,
		);
	});

	it("転送先も確かめて追い、最後の URL を返す", async () => {
		const { reader, requests } = readerFor(
			respond(null, { status: 301, headers: { Location: "/b" } }),
			respond("<p>移動先</p>"),
		);
		const page = await reader.read("https://example.com/a");

		expect(requests.map((request) => request.url)).toEqual([
			"https://example.com/a",
			"https://example.com/b",
		]);
		expect(page.url).toBe("https://example.com/b");
	});

	it.each([
		"http://localhost/",
		"http://127.0.0.1/",
		"http://[::1]/",
		"http://printer.local/",
		"http://intranet/",
		"https://user:pass@example.com/",
		"ftp://example.com/",
		"https://agent.example.com/admin",
		"https://agent.example.com./admin",
		"http://localhost./",
		"http://printer.local./",
	])("公開されていない先や自分の Worker（%s）は取りに行かない", async (url) => {
		const { reader, requests } = readerFor();
		await expect(
			reader.read(url, { blockedHosts: ["agent.example.com"] }),
		).rejects.toBeInstanceOf(WebPageError);
		expect(requests).toEqual([]);
	});

	it("転送先が内部のホストなら取りに行かない", async () => {
		const { reader, requests } = readerFor(
			respond(null, {
				status: 302,
				headers: { Location: "http://169.254.169.254/" },
			}),
		);
		await expect(reader.read("https://example.com/a")).rejects.toThrow(
			/公開されていない/,
		);
		expect(requests).toHaveLength(1);
	});

	it("403 やボットの確認画面は、断られたと伝えて本文を頼む", async () => {
		const { reader } = readerFor(respond("blocked", { status: 403 }));
		await expect(reader.read("https://example.com/a")).rejects.toThrow(
			/自動での読み取りを断っている.*HTTP 403.*本文を貼る/,
		);
	});

	it("PDF はバイト列のまま、転送後の URL と返す", async () => {
		const pdf = pdfOfSize(64);
		const { reader, requests } = readerFor(
			respond(null, { status: 302, headers: { Location: "/files/a.pdf" } }),
			respond(pdf, { headers: { "Content-Type": "application/pdf" } }),
		);
		const page = await reader.read("https://example.com/a");

		expect(page).toEqual({ url: "https://example.com/files/a.pdf", pdf });
		expect(new Headers(requests[0]?.init?.headers).get("Accept")).toContain(
			"application/pdf",
		);
	});

	it("ちょうど 10 MB の PDF は読む", async () => {
		const { reader } = readerFor(
			respond(pdfOfSize(MAX_PDF_BYTES), {
				headers: { "Content-Type": "application/pdf" },
			}),
		);
		const page = await reader.read("https://example.com/a.pdf");

		expect("pdf" in page && page.pdf.byteLength).toBe(MAX_PDF_BYTES);
	});

	it("10 MB を超える PDF は、Content-Length が無くても理由を返す", async () => {
		const { reader } = readerFor(
			respond(pdfOfSize(MAX_PDF_BYTES + 1), {
				headers: { "Content-Type": "application/pdf" },
			}),
		);
		await expect(reader.read("https://example.com/a.pdf")).rejects.toThrow(
			new WebPageError(
				"PDF が 10 MB を超えているため読めません。必要なページだけを抜き出して、ファイルとして送ってください",
			),
		);
	});

	it("Content-Length が 10 MB を超える PDF は本文を読まずに断る", async () => {
		const { reader } = readerFor(
			respond(PDF_HEAD, {
				headers: {
					"Content-Type": "application/pdf",
					"Content-Length": String(MAX_PDF_BYTES + 1),
				},
			}),
		);
		await expect(reader.read("https://example.com/a.pdf")).rejects.toThrow(
			/10 MB を超えている/,
		);
	});

	it("application/pdf でも中身が PDF でなければ断る", async () => {
		const { reader } = readerFor(
			respond("<html>Not Found</html>", {
				headers: { "Content-Type": "application/pdf" },
			}),
		);
		await expect(reader.read("https://example.com/a.pdf")).rejects.toThrow(
			/中身が PDF ではありません/,
		);
	});

	it("meta の charset で Shift_JIS を読む", async () => {
		const bytes = new Uint8Array([
			...new TextEncoder().encode('<meta charset="shift_jis"><p>'),
			0x82,
			0xa0,
			...new TextEncoder().encode("</p>"),
		]);
		const { reader } = readerFor(
			respond(bytes, { headers: { "Content-Type": "text/html" } }),
		);
		expect((await readText(reader, "https://example.com/sjis")).text).toBe(
			"あ",
		);
	});

	it("長い本文は切って truncated にする", async () => {
		const { reader } = readerFor(
			respond("x".repeat(MAX_TEXT_LENGTH + 10), {
				headers: { "Content-Type": "text/plain" },
			}),
		);
		const page = await readText(reader, "https://example.com/long.txt");
		expect(page.text).toHaveLength(MAX_TEXT_LENGTH);
		expect(page.truncated).toBe(true);
	});

	it("本文の無いページは JavaScript のページかもしれないと伝える", async () => {
		const { reader } = readerFor(respond('<div id="root"></div>'));
		await expect(reader.read("https://example.com/spa")).rejects.toThrow(
			/JavaScript/,
		);
	});

	it("英語のスレッドでは理由を英語で返す", async () => {
		const { reader } = localizedReaderFor(
			"en",
			respond("blocked", { status: 403 }),
			respond("gone", { status: 404 }),
			respond('<div id="root"></div>'),
		);

		await expect(reader.read("https://example.com/a")).rejects.toThrow(
			new WebPageError(
				"This page refuses automated reading or needs a login, so it couldn't be read (HTTP 403). Paste its text, or send it as a file such as a PDF",
			),
		);
		await expect(reader.read("https://example.com/b")).rejects.toThrow(
			new WebPageError("The page wasn't found (HTTP 404)"),
		);
		await expect(reader.read("https://example.com/spa")).rejects.toThrow(
			new WebPageError(
				"No text was found on the page. It may be a page drawn with JavaScript. Paste its text, or send it as a file such as a PDF",
			),
		);
		await expect(reader.read("http://localhost/")).rejects.toThrow(
			new WebPageError("Pages on hosts that aren't public can't be read"),
		);
	});
});
