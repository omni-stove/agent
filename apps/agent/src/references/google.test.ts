import { describe, expect, it, vi } from "vitest";
import type { Locale } from "../i18n/locale";
import type { ChatUser } from "../types";
import { GoogleReferenceReader, parseGoogleFileId } from "./google";
import { ReferenceReadError } from "./types";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const bob: ChatUser = { platform: "slack", userId: "U0BOB" };

type Handler = (url: URL) => unknown;

/**
 * A Drive and Sheets API that answers each `<host><path>` with its handler and records the requests. Alice
 * has linked a Google account with the token `ya29.alice`; Bob has not.
 */
function fakeGoogle(
	handlers: Record<string, Handler>,
	locale: Locale = "ja",
) {
	const calls: URL[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		calls.push(url);
		expect(new Headers(init?.headers).get("Authorization")).toBe(
			"Bearer ya29.alice",
		);
		const handler = handlers[`${url.hostname}${url.pathname}`];
		if (handler === undefined) {
			return Response.json(
				{ error: { code: 404, errors: [{ reason: "notFound" }] } },
				{ status: 404 },
			);
		}
		const body = handler(url);
		return body instanceof Response ? body : Response.json(body);
	}) as typeof fetch;
	const tokens = {
		accessToken: vi.fn(async (user: ChatUser) =>
			user.userId === alice.userId ? "ya29.alice" : null,
		),
	};
	return {
		calls,
		tokens,
		reader: new GoogleReferenceReader({
			tokens,
			fetch: fetcher,
			locale: () => locale,
		}),
	};
}

const drive = (id: string) => `www.googleapis.com/drive/v3/files/${id}`;
const file =
	(id: string, name: string, mimeType: string, size?: number) => () => ({
		id,
		name,
		mimeType,
		...(size === undefined ? {} : { size: String(size) }),
	});

describe("parseGoogleFileId", () => {
	it.each([
		["https://docs.google.com/document/d/DOC_1-a/edit#heading=h.x", "DOC_1-a"],
		["https://docs.google.com/spreadsheets/d/SHEET1/edit?gid=0", "SHEET1"],
		["https://docs.google.com/presentation/d/SLIDES1/", "SLIDES1"],
		["https://drive.google.com/file/d/FILE1/view?usp=sharing", "FILE1"],
		["https://drive.google.com/open?id=FILE2", "FILE2"],
	])("%s → %s", (url, id) => {
		expect(parseGoogleFileId(` ${url} `, "ja")).toBe(id);
	});

	it.each([
		"https://drive.google.com/drive/folders/FOLDER1",
		"https://drive.google.com/open",
		"https://docs.google.com/forms/d/FORM1/viewform",
		"http://docs.google.com/document/d/DOC1",
		"https://evil.example.com/document/d/DOC1",
		"not a url",
	])("ファイルを指していなければ断る: %s", (url) => {
		expect(() => parseGoogleFileId(url, "ja")).toThrow(ReferenceReadError);
	});
});

describe("GoogleReferenceReader.handles", () => {
	const { reader } = fakeGoogle({});

	it.each([
		["https://docs.google.com/document/d/DOC1", true],
		["https://drive.google.com/open?id=FILE1", true],
		["https://drive.google.com/drive/folders/FOLDER1", true],
		["http://docs.google.com/document/d/DOC1", false],
		["https://www.google.com/document/d/DOC1", false],
		["https://acme.slack.com/archives/C0SPEC/p1700000000000200", false],
	])("%s → %s", (url, expected) => {
		expect(reader.handles(new URL(url))).toBe(expected);
	});
});

describe("GoogleReferenceReader", () => {
	it("Docs は Markdown に書き出して返す", async () => {
		const { reader, calls, tokens } = fakeGoogle({
			[drive("DOC1")]: file(
				"DOC1",
				"通知の仕様",
				"application/vnd.google-apps.document",
			),
			[`${drive("DOC1")}/export`]: () =>
				new Response("# 通知の仕様\n\n本文", {
					headers: { "Content-Type": "text/markdown" },
				}),
		});
		const url = "https://docs.google.com/document/d/DOC1/edit";

		const snapshot = await reader.read(` ${url} `, alice);

		expect(snapshot).toEqual({
			title: "Google Docs: 通知の仕様",
			url,
			contentType: "text/markdown",
			body: "# 通知の仕様\n\n本文",
		});
		expect(tokens.accessToken).toHaveBeenCalledWith(alice);
		expect(Object.fromEntries(calls[0]?.searchParams ?? [])).toEqual({
			supportsAllDrives: "true",
			fields: "id,name,mimeType,size",
		});
		expect(calls[1]?.searchParams.get("mimeType")).toBe("text/markdown");
	});

	it("Sheets は全シートの値と数式を JSON で返す", async () => {
		const { reader, calls } = fakeGoogle({
			[drive("SHEET1")]: file(
				"SHEET1",
				"売上",
				"application/vnd.google-apps.spreadsheet",
			),
			"sheets.googleapis.com/v4/spreadsheets/SHEET1": () => ({
				properties: { title: "売上" },
				sheets: [
					{ properties: { title: "2026" } },
					{ properties: { title: "Bob's" } },
					{ properties: { title: "空" } },
				],
			}),
			"sheets.googleapis.com/v4/spreadsheets/SHEET1/values:batchGet": () => ({
				spreadsheetId: "SHEET1",
				valueRanges: [
					{
						range: "'2026'!A1:B2",
						values: [
							["月", "金額"],
							["1月", "=SUM(C1:C3)"],
						],
					},
					{ range: "'Bob''s'!A1", values: [["x"]] },
					{ range: "'空'!A1:Z1000" },
				],
			}),
		});

		const snapshot = await reader.read(
			"https://docs.google.com/spreadsheets/d/SHEET1/edit#gid=0",
			alice,
		);

		expect(snapshot).toMatchObject({
			title: "Google Sheets: 売上",
			contentType: "application/json",
		});
		expect(JSON.parse(snapshot.body as string)).toEqual({
			title: "売上",
			sheets: [
				{
					title: "2026",
					values: [
						["月", "金額"],
						["1月", "=SUM(C1:C3)"],
					],
				},
				{ title: "Bob's", values: [["x"]] },
				{ title: "空", values: [] },
			],
		});
		const batchGet = calls.find((call) =>
			call.pathname.endsWith("values:batchGet"),
		);
		expect(batchGet?.searchParams.get("valueRenderOption")).toBe("FORMULA");
		expect(batchGet?.searchParams.getAll("ranges")).toEqual([
			"'2026'",
			"'Bob''s'",
			"'空'",
		]);
	});

	it("Slides は PDF に書き出してバイト列で返す", async () => {
		const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff]);
		const { reader, calls } = fakeGoogle({
			[drive("SLIDES1")]: file(
				"SLIDES1",
				"ロードマップ",
				"application/vnd.google-apps.presentation",
			),
			[`${drive("SLIDES1")}/export`]: () => new Response(pdf),
		});

		const snapshot = await reader.read(
			"https://docs.google.com/presentation/d/SLIDES1/edit",
			alice,
		);

		expect(snapshot).toMatchObject({
			title: "Google Slides: ロードマップ",
			contentType: "application/pdf",
		});
		expect(snapshot.body).toBeInstanceOf(Uint8Array);
		expect(snapshot.body).toEqual(pdf);
		expect(calls[1]?.searchParams.get("mimeType")).toBe("application/pdf");
	});

	it("ドライブの PDF は原文のまま返す", async () => {
		const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
		const { reader, calls } = fakeGoogle({
			[drive("PDF1")]: (url) =>
				url.searchParams.get("alt") === "media"
					? new Response(pdf)
					: file("PDF1", "契約書.pdf", "application/pdf", pdf.byteLength)(),
		});

		const snapshot = await reader.read(
			"https://drive.google.com/file/d/PDF1/view?usp=sharing",
			alice,
		);

		expect(snapshot).toMatchObject({
			title: "Google Drive: 契約書.pdf",
			url: "https://drive.google.com/file/d/PDF1/view?usp=sharing",
			contentType: "application/pdf",
		});
		expect(snapshot.body).toEqual(pdf);
		expect(Object.fromEntries(calls[1]?.searchParams ?? [])).toEqual({
			alt: "media",
			supportsAllDrives: "true",
		});
	});

	it("10MB を超えるファイルはダウンロードせずに断る", async () => {
		const { reader, calls } = fakeGoogle({
			[drive("BIG1")]: file(
				"BIG1",
				"動画.mp4",
				"video/mp4",
				10 * 1024 * 1024 + 1,
			),
		});

		await expect(
			reader.read("https://drive.google.com/open?id=BIG1", alice),
		).rejects.toThrow("10MB を超えるファイルは読めません");
		expect(calls).toHaveLength(1);
	});

	it("Docs の書き出しが Drive の上限を超えれば、大きすぎると伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeGoogle({
			[drive("DOC1")]: file(
				"DOC1",
				"長い文書",
				"application/vnd.google-apps.document",
			),
			[`${drive("DOC1")}/export`]: () =>
				Response.json(
					{ error: { errors: [{ reason: "exportSizeLimitExceeded" }] } },
					{ status: 403 },
				),
		});

		await expect(
			reader.read("https://docs.google.com/document/d/DOC1", alice),
		).rejects.toThrow("10MB を超えるファイルは読めません");
	});

	it.each([
		["application/vnd.google-apps.folder", "フォルダは読めません"],
		["application/vnd.google-apps.shortcut", "ショートカットは読めません"],
		["application/vnd.google-apps.form", "この種類の Google のファイル"],
	])("%s は理由を付けて断る", async (mimeType, message) => {
		const { reader, calls } = fakeGoogle({
			[drive("X1")]: file("X1", "x", mimeType),
		});

		await expect(
			reader.read("https://drive.google.com/open?id=X1", alice),
		).rejects.toThrow(message);
		expect(calls).toHaveLength(1);
	});

	it("Google と連携していなければ、連携するよう伝えて API を呼ばない", async () => {
		const { reader, calls } = fakeGoogle({});

		await expect(
			reader.read("https://docs.google.com/document/d/DOC1", bob),
		).rejects.toThrow(
			new ReferenceReadError(
				"Google の資料を読むには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください",
			),
		);
		expect(calls).toHaveLength(0);
	});

	it("連携した token を更新できなければ、その理由をそのまま返す", async () => {
		const { reader, tokens } = fakeGoogle({});
		tokens.accessToken.mockRejectedValueOnce(
			new ReferenceReadError("Google との連携が切れています"),
		);

		await expect(
			reader.read("https://docs.google.com/document/d/DOC1", alice),
		).rejects.toThrow("Google との連携が切れています");
	});

	it.each([403, 404])(
		"%s なら、依頼した人が読めないか見つからないと伝える",
		async (status) => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { reader } = fakeGoogle({
				[drive("DOC1")]: () =>
					Response.json(
						{
							error: {
								code: status,
								errors: [{ reason: status === 403 ? "forbidden" : "notFound" }],
							},
						},
						{ status },
					),
			});

			await expect(
				reader.read("https://docs.google.com/document/d/DOC1", alice),
			).rejects.toThrow(
				new ReferenceReadError(
					"依頼した人がこの資料を読めないか、資料が見つかりません",
				),
			);
		},
	);

	it.each([
		["429", () => new Response("", { status: 429 })],
		[
			"403 userRateLimitExceeded",
			() =>
				Response.json(
					{ error: { errors: [{ reason: "userRateLimitExceeded" }] } },
					{ status: 403 },
				),
		],
	])("%s なら、しばらく待つよう伝える", async (_, answer) => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeGoogle({ [drive("DOC1")]: answer });

		await expect(
			reader.read("https://docs.google.com/document/d/DOC1", alice),
		).rejects.toThrow("Google の API の呼び出し回数の上限に達しました");
	});

	it("Google に接続できなければ、しばらくしてからやり直すよう伝える", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const reader = new GoogleReferenceReader({
			tokens: { accessToken: async () => "ya29.alice" },
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
			locale: () => "ja",
		});

		await expect(
			reader.read("https://docs.google.com/document/d/DOC1", alice),
		).rejects.toThrow("Google に接続できませんでした");
	});

	it("ファイルを指していない URL は連携を確かめる前に断る", async () => {
		const { reader, tokens } = fakeGoogle({});

		await expect(
			reader.read("https://drive.google.com/drive/folders/FOLDER1", alice),
		).rejects.toThrow("Google ドキュメント・スプレッドシート・スライド");
		expect(tokens.accessToken).not.toHaveBeenCalled();
	});

	it("英語のスレッドでは理由を英語で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeGoogle(
			{
				[drive("FOLDER1")]: file(
					"FOLDER1",
					"Specs",
					"application/vnd.google-apps.folder",
				),
				[drive("FORM1")]: file(
					"FORM1",
					"Survey",
					"application/vnd.google-apps.form",
				),
				[drive("DOC1")]: () => new Response("", { status: 429 }),
			},
			"en",
		);

		expect(reader.sourceName).toBe(
			"Google Docs, Sheets, Slides and Drive files",
		);
		await expect(
			reader.read("https://docs.google.com/document/d/DOC1", bob),
		).rejects.toThrow(
			new ReferenceReadError(
				'To read Google materials, first ask to "connect Google" and link your Google account',
			),
		);
		await expect(
			reader.read("https://drive.google.com/file/d/FOLDER1/view", alice),
		).rejects.toThrow(
			new ReferenceReadError(
				"Folders can't be read. Pass the links to the files in the folder one by one",
			),
		);
		await expect(
			reader.read("https://drive.google.com/file/d/FORM1/view", alice),
		).rejects.toThrow(
			new ReferenceReadError(
				"This kind of Google file (application/vnd.google-apps.form) can't be read. Docs, Sheets, Slides and ordinary files stored on Drive can be read",
			),
		);
		await expect(
			reader.read("https://docs.google.com/document/d/DOC1", alice),
		).rejects.toThrow(
			new ReferenceReadError(
				"The Google API's rate limit was reached. Try again in a while",
			),
		);
		expect(() =>
			parseGoogleFileId("https://drive.google.com/drive/folders/X", "en"),
		).toThrow(
			new ReferenceReadError(
				"Pass the link to a Google Docs, Sheets or Slides file, or to a file on Google Drive",
			),
		);
	});
});
