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

const flat = {
	operation: "save",
	name: "Banner",
	use: "general",
	description: "flat, blue",
	aspect: "landscape",
};

function setup() {
	const { db } = fakeD1();
	const generate = vi.fn(async () => ({
		data: new Uint8Array([1]),
		mimeType: "image/png",
	}));
	const sessionOf = (channelId: string, ts: string) => {
		const script: Scripted[] = [];
		const messages: MessagesClient = {
			create: async (params) =>
				({
					// The call that writes the prompt is answered with what it was given.
					content: [{ type: "text", text: params.messages[0]?.content }],
					stop_reason: "end_turn",
					id: "msg_1",
					type: "message",
					role: "assistant",
					model: params.model,
					stop_sequence: null,
					usage: { input_tokens: 1, output_tokens: 1 },
					...(params.tools === undefined ? {} : script.shift()),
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
			imageGenerators: { general: { generate }, background: { generate } },
		});
		const call = (name: string, input: unknown) => {
			script.push(...calling(name, input));
			return session.converse({
				threadId,
				threadUrl: "https://example.com/thread",
				channel: { platform: "slack", channelId },
				user: alice,
				posts: ["画像"],
			});
		};
		return { session, call };
	};
	return { generate, sessionOf };
}

it("あるチャンネルで残したテンプレートで、別のチャンネルからも描ける", async () => {
	const t = setup();
	const saved = await t.sessionOf("C0DEV", "1.0").call("image_template", flat);
	expect(saved.toolCalls[0]?.error).toBe(null);

	const drawn = await t
		.sessionOf("C0OTHER", "2.0")
		.call("generate_image", { template: "banner", description: "a cat" });
	expect(drawn.posts).toMatchObject([{ kind: "images" }]);
	expect(t.generate.mock.calls).toEqual([
		[
			{
				prompt:
					"<template>\nflat, blue\n</template>\n\n<request>\na cat\n</request>",
				aspect: "landscape",
			},
		],
	]);
});

it("フォームで選んだテンプレートを入力と合わせて描き、デフォルトの内容は混ざらない", async () => {
	const t = setup();
	const { session, call } = t.sessionOf("C0DEV", "1.0");
	await call("image_template", flat);
	await call("image_template", {
		operation: "save",
		name: "Forest",
		use: "background",
		description: "watercolor",
	});
	await call("image_template", { operation: "set_default", name: "Banner" });

	const asked = await call("generate_image", {});
	expect(asked.posts).toMatchObject([{ kind: "image_request" }]);
	expect(await session.imageRequest(1)).toMatchObject({
		request: { template: "Banner", description: null, aspect: null },
		templates: [{ name: "Banner" }, { name: "Forest" }],
		defaultTemplate: "Banner",
	});

	const form = { description: "a deer", aspect: null };
	expect(
		await session.completeImageRequest(1, { ...form, template: "Gone" }, alice),
	).toMatchObject({ kind: "rejected", field: "template" });
	expect(
		await session.completeImageRequest(
			1,
			{ ...form, template: "Forest" },
			alice,
		),
	).toMatchObject({
		kind: "chosen",
		request: { use: "background", template: "Forest" },
	});
	await session.drawImageRequest(1);
	expect(t.generate.mock.calls).toEqual([
		[
			{
				prompt:
					"<template>\nwatercolor\n</template>\n\n<request>\na deer\n</request>",
				aspect: "landscape",
			},
		],
	]);
});

it("プロンプトを確認するときは、承認するまで描かず、書き換えたプロンプトのまま描く", async () => {
	const t = setup();
	const { session, call } = t.sessionOf("C0DEV", "1.0");
	await call("image_template", flat);
	await call("generate_image", {});
	const form = {
		template: "Banner",
		description: "a cat",
		aspect: null,
		preview: true,
	};
	expect(await session.completeImageRequest(1, form, alice)).toMatchObject({
		kind: "drafted",
		draft: { id: 1, use: "general", aspect: "landscape", prompt: null },
	});
	expect(await session.imageRequest(1)).toMatchObject({
		request: {
			status: "awaiting_details",
			use: null,
			description: "a cat",
			aspect: null,
			template: "Banner",
		},
	});
	expect((await session.writeImageDraft(1, 1))?.prompt).toContain("a cat");
	expect((await session.writeImageDraft(1, 1, false))?.prompt).toContain(
		"a cat",
	);

	await session.completeImageRequest(1, form, alice);
	expect(await session.writeImageDraft(1, 1)).toBe(null);
	expect(session.approveImagePrompt(1, 1, "old", alice)).toMatchObject({
		kind: "rejected",
	});
	expect(session.approveImagePrompt(1, 2, " ", alice)).toMatchObject({
		kind: "rejected",
		reason: "プロンプトを入力してください",
	});
	expect(
		session.approveImagePrompt(1, 2, "x", { ...alice, userId: "U0OTHER" }),
	).toMatchObject({ kind: "rejected" });
	expect(t.generate).not.toHaveBeenCalled();

	expect(
		session.approveImagePrompt(1, 2, "A red cat, flat.", alice),
	).toMatchObject({ kind: "chosen", request: { use: "general", draft: null } });
	await session.drawImageRequest(1);
	expect(t.generate.mock.calls).toEqual([
		[{ prompt: "A red cat, flat.", aspect: "landscape" }],
	]);
});
