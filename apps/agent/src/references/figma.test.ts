import { describe, expect, it, vi } from "vitest";
import type { Locale } from "../i18n/locale";
import type { ChatUser } from "../types";
import { FigmaReferenceReader, parseFigmaUrl } from "./figma";
import { ReferenceReadError } from "./types";

const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const fileKey = "AbCdEf0123456789xyzABC";
const frameUrl = `https://www.figma.com/design/${fileKey}/Checkout?node-id=12-345&t=abc-0`;
const imageUrl =
	"https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/rendered-12-345";
const png = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);

interface Call {
	url: URL;
	token: string | null;
}

type Handler = (query: URLSearchParams) => unknown;

/**
 * A Figma API that answers `files/<key>/nodes` and `images/<key>` (the path after `/v1/`) with its handlers,
 * and the rendered image at {@link imageUrl} with {@link png}. A handler's `{ status, err }` is sent with that
 * status, as Figma does.
 */
function fakeFigma(
	handlers: Partial<Record<"nodes" | "images" | "image", Handler>> = {},
	{ token }: { token: string | undefined } = { token: "figd_test" },
	locale: Locale = "ja",
) {
	const calls: Call[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		calls.push({
			url,
			token: new Headers(init?.headers).get("X-Figma-Token"),
		});
		let handler: Handler | undefined;
		let fallback: Handler;
		if (url.href.startsWith(imageUrl)) {
			handler = handlers.image;
			fallback = () =>
				new Response(png, { headers: { "Content-Type": "image/png" } });
		} else if (url.pathname === `/v1/files/${fileKey}/nodes`) {
			handler = handlers.nodes;
			fallback = () => nodes("Checkout", "12:345", "決済画面");
		} else if (url.pathname === `/v1/images/${fileKey}`) {
			handler = handlers.images;
			fallback = () => ({ err: null, images: { "12:345": imageUrl } });
		} else {
			return Response.json({ status: 404, err: "Not found" }, { status: 404 });
		}
		const answer = (handler ?? fallback)(url.searchParams);
		if (answer instanceof Response) {
			return answer;
		}
		const status = (answer as { status?: number }).status ?? 200;
		return Response.json(answer, { status });
	}) as typeof fetch;
	return {
		calls,
		reader: new FigmaReferenceReader({
			token,
			fetch: fetcher,
			locale: () => locale,
		}),
	};
}

function nodes(fileName: string, nodeId: string, frameName: string) {
	return {
		name: fileName,
		nodes: {
			[nodeId]: { document: { id: nodeId, name: frameName, type: "FRAME" } },
		},
	};
}

describe("parseFigmaUrl", () => {
	it.each([
		[frameUrl, fileKey, "12:345"],
		[
			`https://figma.com/file/${fileKey}/Checkout?node-id=12%3A345`,
			fileKey,
			"12:345",
		],
		[`https://www.figma.com/design/${fileKey}?node-id=0-1`, fileKey, "0:1"],
		[
			`https://www.figma.com/design/${fileKey}/branch/BrAnCh0123456789/Checkout?node-id=1-2`,
			"BrAnCh0123456789",
			"1:2",
		],
		[
			`https://www.figma.com/design/${fileKey}/Checkout?node-id=I1-2%3B3-4`,
			fileKey,
			"I1:2;3:4",
		],
	])("%s → %s %s", (url, key, nodeId) => {
		expect(parseFigmaUrl(url, "ja")).toEqual({ fileKey: key, nodeId });
	});

	it.each([
		`https://www.figma.com/design/${fileKey}/Checkout`,
		`https://www.figma.com/design/${fileKey}/Checkout?node-id=`,
		`https://www.figma.com/file/${fileKey}/Checkout?node-id=frame`,
	])("node-id がなければフレームを選んでリンクを貼るよう伝える: %s", (url) => {
		expect(() => parseFigmaUrl(url, "ja")).toThrow(
			new ReferenceReadError(
				"Figma でフレームを選び、リンクをコピーして貼ってください",
			),
		);
		expect(() => parseFigmaUrl(url, "en")).toThrow(
			new ReferenceReadError(
				"Select a frame in Figma, copy its link and paste it",
			),
		);
	});

	it.each([
		`https://www.figma.com/proto/${fileKey}/Checkout?node-id=12-345`,
		`https://www.figma.com/board/${fileKey}/Ideas?node-id=12-345`,
		"https://www.figma.com/files/recents",
		`http://www.figma.com/design/${fileKey}/Checkout?node-id=12-345`,
		`https://figma.example.com/design/${fileKey}/Checkout?node-id=12-345`,
		"not a url",
	])("デザインファイルのリンクでなければ断る: %s", (url) => {
		expect(() => parseFigmaUrl(url, "ja")).toThrow(ReferenceReadError);
	});
});

describe("FigmaReferenceReader.handles", () => {
	const { reader } = fakeFigma();

	it.each([
		[frameUrl, true],
		[`https://figma.com/file/${fileKey}/Checkout`, true],
		[`https://www.figma.com/proto/${fileKey}/Checkout`, true],
		[`http://www.figma.com/design/${fileKey}/Checkout`, false],
		[`https://www.figma.com.example.com/design/${fileKey}`, false],
		["https://www.notion.so/acme/Spec-0123456789abcdef0123456789abcdef", false],
	])("%s → %s", (url, expected) => {
		expect(reader.handles(new URL(url))).toBe(expected);
	});
});

describe("FigmaReferenceReader", () => {
	it("node-id 付きのリンクを、2 倍で書き出したフレームの PNG にする", async () => {
		const { reader, calls } = fakeFigma();

		const snapshot = await reader.read(` ${frameUrl} `, alice);

		expect(snapshot).toEqual({
			title: "Figma: Checkout / 決済画面",
			url: frameUrl,
			contentType: "image/png",
			body: png,
		});
		expect(calls.map((call) => call.url.pathname)).toEqual([
			`/v1/files/${fileKey}/nodes`,
			`/v1/images/${fileKey}`,
			new URL(imageUrl).pathname,
		]);
		expect(calls[0]?.url.searchParams.get("ids")).toBe("12:345");
		expect(Object.fromEntries(calls[1]?.url.searchParams ?? [])).toEqual({
			ids: "12:345",
			format: "png",
			scale: "2",
		});
		expect(calls.map((call) => call.token)).toEqual([
			"figd_test",
			"figd_test",
			null,
		]);
	});

	it("node-id がないリンクは、API を呼ばずにフレームのリンクを貼るよう伝える", async () => {
		const { reader, calls } = fakeFigma();

		await expect(
			reader.read(`https://www.figma.com/design/${fileKey}/Checkout`, alice),
		).rejects.toThrow(
			new ReferenceReadError(
				"Figma でフレームを選び、リンクをコピーして貼ってください",
			),
		);
		expect(calls).toHaveLength(0);
	});

	it.each([undefined, "", " "])(
		"FIGMA_TOKEN が %j なら handles はしたまま、読むときにまだ設定されていないと伝える",
		async (token) => {
			const { reader, calls } = fakeFigma({}, { token });

			expect(reader.handles(new URL(frameUrl))).toBe(true);
			await expect(reader.read(frameUrl, alice)).rejects.toThrow(
				new ReferenceReadError("Figma はまだ設定されていません"),
			);
			expect(calls).toHaveLength(0);
		},
	);

	it("token が通らなければ、FIGMA_TOKEN を確かめるよう伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeFigma({
			nodes: () => ({ status: 403, err: "Invalid token" }),
		});

		await expect(reader.read(frameUrl, alice)).rejects.toThrow(
			new ReferenceReadError(
				"Figma の token が通りませんでした。管理者に FIGMA_TOKEN が有効か確かめてもらってください",
			),
		);
	});

	it("token の持ち主がファイルを見られなければ、共有するよう伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader, calls } = fakeFigma({
			nodes: () => ({ status: 403, err: "Forbidden" }),
		});

		await expect(reader.read(frameUrl, alice)).rejects.toThrow(
			new ReferenceReadError(
				"FIGMA_TOKEN の持ち主にこの Figma のファイルを見る権限がないため読めません。ファイルをその人に共有してください",
			),
		);
		expect(calls).toHaveLength(1);
	});

	it("ファイルが見つからなければ、リンクを確かめるよう伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeFigma({
			nodes: () => ({ status: 404, err: "Not found" }),
		});

		await expect(reader.read(frameUrl, alice)).rejects.toThrow(
			"その Figma のファイルが見つからないか",
		);
	});

	it.each([
		["null", { name: "Checkout", nodes: { "12:345": null } }],
		["含まれない", { name: "Checkout", nodes: {} }],
	])(
		"node が %s なら、フレームを選び直すよう伝えて画像は書き出さない",
		async (_case, answer) => {
			const { reader, calls } = fakeFigma({ nodes: () => answer });

			await expect(reader.read(frameUrl, alice)).rejects.toThrow(
				new ReferenceReadError(
					"そのフレームがファイルに見つかりません。削除されたかもしれません。Figma でフレームを選び直し、リンクをコピーして貼ってください",
				),
			);
			expect(calls).toHaveLength(1);
		},
	);

	it("呼び出し回数の上限に達したら、しばらく待つよう伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeFigma({
			images: () =>
				new Response(
					JSON.stringify({ status: 429, err: "Rate limit exceeded" }),
					{ status: 429, headers: { "Retry-After": "30" } },
				),
		});

		await expect(reader.read(frameUrl, alice)).rejects.toThrow(
			new ReferenceReadError(
				"Figma の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
			),
		);
	});

	it("Figma がフレームを画像にできなければ、その旨を伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader, calls } = fakeFigma({
			images: () => ({ err: null, images: { "12:345": null } }),
		});

		await expect(reader.read(frameUrl, alice)).rejects.toThrow(
			"Figma がこのフレームを画像にできませんでした",
		);
		expect(calls).toHaveLength(2);
	});

	it("10MB を超える画像は読まない", async () => {
		const { reader } = fakeFigma({
			image: () =>
				new Response(new Uint8Array(10 * 1024 * 1024 + 1), {
					headers: { "Content-Type": "image/png" },
				}),
		});

		await expect(reader.read(frameUrl, alice)).rejects.toThrow(
			"フレームの画像が 10MB を超えるため読めません",
		);
	});

	it("Figma が 5xx を返したら、しばらくしてからやり直すよう伝える", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeFigma({
			nodes: () => ({ status: 503, err: "Service Unavailable" }),
		});

		await expect(reader.read(frameUrl, alice)).rejects.toThrow(
			"Figma の API が応答しませんでした（503）",
		);
	});

	it("Figma に接続できなければ、しばらくしてからやり直すよう伝える", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const reader = new FigmaReferenceReader({
			token: "figd_test",
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
			locale: () => "ja",
		});

		await expect(reader.read(frameUrl, alice)).rejects.toThrow(
			new ReferenceReadError(
				"Figma に接続できませんでした。しばらくしてからやり直してください",
			),
		);
	});

	it("英語のスレッドでは、名前のないフレームを Untitled とし、理由を英語で返す", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { reader } = fakeFigma(
			{ nodes: () => nodes("Checkout", "12:345", " ") },
			undefined,
			"en",
		);
		const { reader: forbidden } = fakeFigma(
			{ nodes: () => ({ status: 403, err: "Forbidden" }) },
			undefined,
			"en",
		);
		const { reader: unset } = fakeFigma({}, { token: undefined }, "en");

		await expect(reader.read(frameUrl, alice)).resolves.toMatchObject({
			title: "Figma: Checkout / Untitled",
		});
		expect(reader.sourceName).toBe("Figma frames");
		await expect(forbidden.read(frameUrl, alice)).rejects.toThrow(
			new ReferenceReadError(
				"The owner of FIGMA_TOKEN can't view this Figma file, so it can't be read. Share the file with them",
			),
		);
		await expect(unset.read(frameUrl, alice)).rejects.toThrow(
			new ReferenceReadError("Figma is not set up yet"),
		);
	});
});
