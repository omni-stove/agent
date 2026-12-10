import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "../../types";
import type { MessagesClient } from "../conversation";
import { ToolError, toolErrorMessage } from "../errors";
import { webSearchTool } from "./web-search";

const context = { locale: "ja" } as unknown as ToolContext;

/** A Messages API response that stopped for `stopReason` with `text` as its only content. */
function response(
	stopReason: Anthropic.Messages.StopReason,
	text = "",
): Anthropic.Messages.Message {
	return {
		content: text === "" ? [] : [{ type: "text", text, citations: null }],
		stop_reason: stopReason,
	} as unknown as Anthropic.Messages.Message;
}

function tool(create: MessagesClient["create"]) {
	return webSearchTool({ messages: { create }, onResponse: () => {} });
}

/** What the conversation does with the {@link ToolError} `promise` rejects with. */
async function told(promise: Promise<unknown>) {
	const error = await promise.catch((thrown: unknown) => thrown);
	expect(error).toBeInstanceOf(ToolError);
	return toolErrorMessage(error, "ja");
}

describe("web_search", () => {
	it("検索の API が失敗すれば、待ってやり直すよう、そのまま投稿させる", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const search = tool(async () => {
			throw new Anthropic.InternalServerError(
				500,
				undefined,
				"overloaded",
				new Headers(),
			);
		});

		expect(await told(search.run({ question: "x" }, context))).toEqual({
			message: "Web 検索に失敗しました。しばらくしてからやり直してください",
			expected: true,
			final: true,
		});
		vi.restoreAllMocks();
	});

	it("検索するモデルが断れば、その旨をそのまま投稿させる", async () => {
		const search = tool(async () => response("refusal"));

		expect(await told(search.run({ question: "x" }, context))).toEqual({
			message: "この内容は Web で調べられませんでした",
			expected: true,
			final: true,
		});
	});

	it("答えが見つからなければ、問いを変えられるようモデルに返す", async () => {
		const search = tool(async () => response("end_turn"));

		expect(await told(search.run({ question: "x" }, context))).toEqual({
			message: "Web 検索で答えが見つかりませんでした",
			expected: true,
			final: false,
		});
	});
});
