import type Anthropic from "@anthropic-ai/sdk";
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

it("描いた画像には依頼を添え、同じプロンプトで描き直す", async () => {
	const run = threadDatabase();
	new ImageRequestStore(run, undefined, () => "ja").create({
		use: "character",
		description: "銀髪の騎士",
		aspect: null,
		requestedBy: alice,
	});
	const generate = vi
		.fn()
		.mockResolvedValue({ data: new Uint8Array([1]), mimeType: "image/png" });
	const create = vi.fn(
		async () =>
			({
				content: [{ type: "text", text: "a knight in silver armor" }],
				stop_reason: "end_turn",
				usage: { input_tokens: 1, output_tokens: 1 },
			}) as unknown as Anthropic.Messages.Message,
	);
	const session = new ThreadSession({
		env: { DB: fakeD1().db } as unknown as Env,
		run,
		threadId: THREAD_ID,
		schedule: async () => {},
		scheduleNotice: async () => "notice",
		cancelNotice: async () => false,
		imageGenerators: { character: { generate } },
		messages: { create },
	});
	await session.completeImageRequest(1, {}, alice);
	expect(await session.drawImageRequest(1)).toMatchObject({
		posts: [
			{
				kind: "images",
				request: { id: 1, prompt: "a knight in silver armor" },
			},
		],
	});
	session.rememberImageCard(1, "M1");
	expect(session.retryImageRequest(1, alice).kind).toBe("chosen");
	await session.drawImageRequest(1);
	expect(create).toHaveBeenCalledTimes(1);
	expect(generate).toHaveBeenLastCalledWith(
		expect.objectContaining({ prompt: "a knight in silver armor" }),
	);
	expect(session.closeImageRedraws()).toMatchObject([{ cardMessageId: "M1" }]);
});
