import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadFile } from "../types";
import { SlackFileDownloader, ThreadFileError } from "./files";

const FILE: ThreadFile = {
	name: "receipt.jpg",
	mimeType: "image/jpeg",
	size: 4,
	url: "https://files.slack.com/files-pri/T1-F1/receipt.jpg",
};

const IMAGES = {
	maxBytes: 10,
	accept: (type: string) => type.startsWith("image/"),
};

function fakeSlack(answer: () => Response) {
	const requests: { url: string; init: RequestInit | undefined }[] = [];
	const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push({ url: String(input), init });
		return answer();
	}) as typeof fetch;
	return {
		requests,
		downloader: new SlackFileDownloader({
			token: "xoxb-secret",
			fetch: fetcher,
		}),
	};
}

async function failure(promise: Promise<unknown>): Promise<ThreadFileError> {
	const error = await promise.catch((thrown: unknown) => thrown);
	if (!(error instanceof ThreadFileError)) {
		throw new Error(`expected a ThreadFileError, got ${String(error)}`);
	}
	return error;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("SlackFileDownloader", () => {
	it("bot token を付けて取得し、バイト列と Content-Type の MIME 型を返す", async () => {
		const slack = fakeSlack(
			() =>
				new Response(new Uint8Array([1, 2, 3, 4]), {
					headers: { "Content-Type": "image/png; charset=binary" },
				}),
		);

		const file = await slack.downloader.download(FILE, IMAGES);

		expect(file).toEqual({
			bytes: new Uint8Array([1, 2, 3, 4]),
			name: "receipt.jpg",
			mimeType: "image/png",
		});
		expect(slack.requests).toHaveLength(1);
		expect(slack.requests[0].url).toBe(FILE.url);
		expect(
			new Headers(slack.requests[0].init?.headers).get("Authorization"),
		).toBe("Bearer xoxb-secret");
		expect(slack.requests[0].init?.redirect).toBe("manual");
	});

	it.each([
		"http://files.slack.com/files-pri/T1-F1/x",
		"https://example.com/files-pri/T1-F1/x",
		"https://files.slack.com.evil.example/x",
		"https://user:pass@files.slack.com/x",
		"not a url",
	])(
		"files.slack.com の https でない URL (%s) には token を送らない",
		async (url) => {
			const slack = fakeSlack(() => new Response("x"));

			const error = await failure(
				slack.downloader.download({ ...FILE, url }, IMAGES),
			);

			expect(error.kind).toBe("unsupported_url");
			expect(slack.requests).toHaveLength(0);
		},
	);

	it("Slack のサインイン画面（HTML）が返れば、files:read を確かめるよう伝える", async () => {
		const slack = fakeSlack(
			() =>
				new Response("<!DOCTYPE html>", {
					headers: { "Content-Type": "text/html; charset=utf-8" },
				}),
		);

		const error = await failure(slack.downloader.download(FILE, IMAGES));

		expect(error.kind).toBe("forbidden");
		expect(error.message).toContain("files:read");
	});

	it.each([401, 403, 404, 302])(
		"%i は読めないファイルとして扱う",
		async (status) => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const slack = fakeSlack(
				() =>
					new Response(null, {
						status,
						headers: { Location: "https://elsewhere.example/x" },
					}),
			);

			expect(
				(await failure(slack.downloader.download(FILE, IMAGES))).kind,
			).toBe("forbidden");
		},
	);

	it("5xx と通信の失敗は、時間をおくよう伝える", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const failing = fakeSlack(() => new Response("oops", { status: 503 }));
		expect(
			(await failure(failing.downloader.download(FILE, IMAGES))).kind,
		).toBe("unavailable");

		const unreachable = new SlackFileDownloader({
			token: "xoxb-secret",
			fetch: (async () => {
				throw new TypeError("network down");
			}) as typeof fetch,
		});
		expect((await failure(unreachable.download(FILE, IMAGES))).kind).toBe(
			"unavailable",
		);
	});

	it("受け付けない MIME 型は取り込まない", async () => {
		const slack = fakeSlack(
			() =>
				new Response("%PDF", {
					headers: { "Content-Type": "application/pdf" },
				}),
		);

		expect((await failure(slack.downloader.download(FILE, IMAGES))).kind).toBe(
			"unsupported_type",
		);
	});

	it("Content-Type が無ければ、ファイルの MIME 型で判断する", async () => {
		const slack = fakeSlack(() => new Response(new Uint8Array([1])));

		const file = await slack.downloader.download(FILE, IMAGES);

		expect(file.mimeType).toBe("image/jpeg");
	});

	it("Slack が示す大きさが上限を超えていれば、取得しない", async () => {
		const slack = fakeSlack(() => new Response("x"));

		const error = await failure(
			slack.downloader.download({ ...FILE, size: 11 }, IMAGES),
		);

		expect(error.kind).toBe("too_large");
		expect(slack.requests).toHaveLength(0);
	});

	it("Content-Length が上限を超えていれば、本文を読まない", async () => {
		const slack = fakeSlack(
			() =>
				new Response(new Uint8Array(4), {
					headers: { "Content-Type": "image/jpeg", "Content-Length": "11" },
				}),
		);

		expect(
			(
				await failure(
					slack.downloader.download({ ...FILE, size: null }, IMAGES),
				)
			).kind,
		).toBe("too_large");
	});

	it("Content-Length が無くても、読んだ大きさが上限を超えた時点でやめる", async () => {
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(6));
				controller.enqueue(new Uint8Array(6));
				controller.close();
			},
		});
		const slack = fakeSlack(
			() => new Response(body, { headers: { "Content-Type": "image/jpeg" } }),
		);

		expect(
			(
				await failure(
					slack.downloader.download({ ...FILE, size: null }, IMAGES),
				)
			).kind,
		).toBe("too_large");
	});
});
