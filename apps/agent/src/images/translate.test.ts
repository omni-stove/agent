import { afterEach, expect, it, vi } from "vitest";
import type { MessagesClient } from "../conversation/conversation";
import { translateDescription } from "./translate";

function client(text: string, stop_reason = "end_turn") {
	const create = vi.fn(async () => ({
		model: "m",
		content: [{ type: "text", text }],
		stop_reason,
		usage: { input_tokens: 3, output_tokens: 2 },
	}));
	return { create, messages: { create } as unknown as MessagesClient };
}

afterEach(() => {
	vi.restoreAllMocks();
});

it("英語の説明は、呼び出さずにそのまま返す", async () => {
	const { create, messages } = client("x");
	expect(await translateDescription(messages, "a knight", () => {})).toBe(
		"a knight",
	);
	expect(create).not.toHaveBeenCalled();
});

it("日本語の説明を英語に訳し、使ったトークンを渡す", async () => {
	const onUsage = vi.fn();
	const { messages } = client(" a silver-haired knight ");
	expect(await translateDescription(messages, "銀髪の騎士", onUsage)).toBe(
		"a silver-haired knight",
	);
	expect(onUsage).toHaveBeenCalledWith({
		model: "m",
		inputTokens: 3,
		outputTokens: 2,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
	});
});

it.each([
	["refusal", "refused"],
	["max_tokens", "failed"],
])("訳が %s で止まったら %s として失敗する", async (stop, kind) => {
	const { messages } = client("a kni", stop);
	await expect(
		translateDescription(messages, "騎士", () => {}),
	).rejects.toMatchObject({ kind });
});

it("API が落ちていたら failed として失敗する", async () => {
	const messages = {
		create: async () => {
			throw new Error("down");
		},
	};
	await expect(
		translateDescription(messages, "騎士", () => {}),
	).rejects.toMatchObject({ kind: "failed" });
});
