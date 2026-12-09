import { describe, expect, it } from "vitest";
import { ChatHistoryError } from "../chat-history/types";
import { DocumentWriteError } from "../documents/types";
import { ReferenceReadError } from "../references/types";
import { ToolError, toolErrorMessage } from "./errors";

describe("toolErrorMessage", () => {
	it.each([
		new ToolError("ツールの理由"),
		new ReferenceReadError("読めない理由"),
		new DocumentWriteError("作れない理由"),
		new ChatHistoryError("スレッドを読めない理由"),
	])("$name の理由はそのまま伝える", (error) => {
		expect(toolErrorMessage(error, "en")).toEqual({
			message: error.message,
			expected: true,
		});
	});

	it("理由を持たないエラーは内部エラーとしてスレッドの言語で伝える", () => {
		expect(toolErrorMessage(new Error("D1 down"), "ja")).toEqual({
			message:
				"agent の内部でエラーが起きたため、この操作はできませんでした。しばらくしてからやり直してください",
			expected: false,
		});
		expect(toolErrorMessage(new Error("D1 down"), "en")).toEqual({
			message:
				"An internal error in the agent kept this from being done. Try again in a while",
			expected: false,
		});
	});
});
