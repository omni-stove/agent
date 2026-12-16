import type Anthropic from "@anthropic-ai/sdk";
import { expect, it, vi } from "vitest";
import { ThreadSession } from "../agents/thread-session";
import type { MessagesClient } from "../conversation/conversation";
import { fakeD1 } from "../d1.test-helper";
import { alice, threadDatabase } from "../questions/thread.test-helper";
import type { Env } from "../types";

type Scripted = Pick<Anthropic.Messages.Message, "content" | "stop_reason">;

/** A response that calls `name`, then one that ends the turn. */
const calling = (name: string, input: unknown): Scripted[] =>
	[
		{
			content: [{ type: "tool_use", id: "toolu_1", name, input }],
			stop_reason: "tool_use",
		},
		{ content: [{ type: "text", text: "OK" }], stop_reason: "end_turn" },
	] as unknown as Scripted[];

it("あるスレッドで残したテンプレートで、同じチャンネルの別のスレッドから描ける。別のチャンネルでは使えない", async () => {
	const { db } = fakeD1();
	const generate = vi.fn(async () => ({
		data: new Uint8Array([1]),
		mimeType: "image/png",
	}));
	const turn = async (
		channelId: string,
		ts: string,
		name: string,
		input: unknown,
	) => {
		const script = calling(name, input);
		const messages: MessagesClient = {
			create: async (params) =>
				({
					id: "msg_1",
					type: "message",
					role: "assistant",
					model: params.model,
					stop_sequence: null,
					usage: { input_tokens: 1, output_tokens: 1 },
					...script.shift(),
				}) as unknown as Anthropic.Messages.Message,
		};
		const threadId = `slack:${channelId}:${ts}`;
		const session = new ThreadSession({
			env: { DB: db } as unknown as Env,
			run: threadDatabase(),
			threadId,
			schedule: async () => {},
			scheduleNotice: async () => "notice",
			cancelNotice: async () => false,
			messages,
			imageGenerators: { general: { generate } },
		});
		return session.converse({
			threadId,
			threadUrl: "https://example.com/thread",
			channel: { platform: "slack", channelId },
			user: alice,
			posts: ["画像"],
		});
	};
	const draw = { template: "banner", description: "a cat" };

	const saved = await turn("C0DEV", "1.0", "image_template", {
		operation: "save",
		name: "Banner",
		use: "general",
		description: "flat, blue",
		aspect: "landscape",
	});
	expect(saved.toolCalls[0]?.error).toBe(null);

	const drawn = await turn("C0DEV", "2.0", "generate_image", draw);
	expect(drawn.posts).toMatchObject([{ kind: "images" }]);
	expect(generate.mock.calls).toEqual([
		[{ prompt: "a cat\n\nflat, blue", aspect: "landscape" }],
	]);

	const elsewhere = await turn("C0OTHER", "3.0", "generate_image", draw);
	expect(elsewhere.toolCalls[0]?.error).toContain("まだ 1 件もありません");
	expect(generate).toHaveBeenCalledTimes(1);
});
