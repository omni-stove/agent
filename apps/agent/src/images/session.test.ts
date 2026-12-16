import { afterEach, expect, it, vi } from "vitest";
import { ThreadSession } from "../agents/thread-session";
import { fakeD1 } from "../d1.test-helper";
import {
	alice,
	THREAD_ID,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { Env } from "../types";
import { ImageRequestStore } from "./store";

afterEach(() => {
	vi.restoreAllMocks();
});

it("サービスの応答を読めないような想定外の失敗でも、失敗した依頼と理由の投稿を返し、描き直せる", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const run = threadDatabase();
	new ImageRequestStore(run, undefined, () => "ja").create({
		use: "character",
		description: "a knight",
		aspect: null,
		requestedBy: alice,
	});
	const generate = vi
		.fn()
		.mockRejectedValueOnce(new SyntaxError("not JSON"))
		.mockResolvedValue({ data: new Uint8Array([1]), mimeType: "image/png" });
	const session = new ThreadSession({
		env: { DB: fakeD1().db } as unknown as Env,
		run,
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		imageGenerators: {
			character: { generate },
		},
	});
	await session.completeImageRequest(1, {}, alice);
	expect(await session.drawImageRequest(1)).toMatchObject({
		request: { status: "failed" },
		posts: [
			{
				kind: "markdown",
				text: "キャラクターを生成できませんでした。しばらくしてからやり直してください",
			},
		],
	});
	expect(session.retryImageRequest(1, alice).kind).toBe("chosen");
	expect(await session.drawImageRequest(1)).toMatchObject({
		request: { status: "drawn" },
		posts: [{ kind: "images" }],
	});
});
