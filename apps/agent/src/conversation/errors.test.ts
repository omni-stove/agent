import { describe, expect, it } from "vitest";
import { ChatHistoryError } from "../chat-history/types";
import { ChatSearchError } from "../chat-search/types";
import { DocumentWriteError } from "../documents/types";
import { GitHubError } from "../github/errors";
import { QuestionError } from "../questions/errors";
import { ReferenceReadError } from "../references/types";
import { invalidInput } from "../users/access";
import { refusalError, ToolError, toolErrorMessage } from "./errors";

describe("toolErrorMessage", () => {
	it.each([
		new ReferenceReadError("読めない理由"),
		new DocumentWriteError("作れない理由"),
		new ChatSearchError("探せない理由"),
		new ChatHistoryError("スレッドを読めない理由"),
		new ToolError("権限がない理由", { final: true }),
	])("$name の理由はそのまま投稿するものとして返す", (error) => {
		expect(toolErrorMessage(error, "en")).toEqual({
			message: error.message,
			expected: true,
			final: true,
		});
	});

	it.each([
		new ToolError("ツールの理由"),
		new QuestionError("選択肢の ID が違う理由"),
	])("$name の理由はモデルが直せるものとして返す", (error) => {
		expect(toolErrorMessage(error, "en")).toEqual({
			message: error.message,
			expected: true,
			final: false,
		});
	});

	it("ToolError は final を指定したときだけ final になる", () => {
		expect(new ToolError("x").final).toBe(false);
		expect(new ToolError("x", { final: false }).final).toBe(false);
		expect(new ToolError("x", { final: true }).final).toBe(true);
	});

	it("GitHubError は理由を final として返す", () => {
		const error = new GitHubError(
			"Issue の取得",
			"Issue の取得に失敗しました: 見つかりません",
			404,
			"GET /repos/o/r/issues/9 → 404",
		);
		expect(toolErrorMessage(error, "ja")).toEqual({
			message: error.reason,
			expected: true,
			final: true,
		});
	});

	it("理由を持たないエラーは内部エラーとしてスレッドの言語で伝え、final にする", () => {
		expect(toolErrorMessage(new Error("D1 down"), "ja")).toEqual({
			message:
				"agent の内部でエラーが起きたため、この操作はできませんでした。しばらくしてからやり直してください",
			expected: false,
			final: true,
		});
		expect(toolErrorMessage(new Error("D1 down"), "en")).toEqual({
			message:
				"An internal error in the agent kept this from being done. Try again in a while",
			expected: false,
			final: true,
		});
	});
});

describe("refusalError", () => {
	it("断られた理由は final にし、入力の書き方の誤りだけはモデルに返す", () => {
		const denied = refusalError({ ok: false, reason: "管理者だけができます" });
		expect(denied).toBeInstanceOf(ToolError);
		expect(denied).toMatchObject({
			message: "管理者だけができます",
			final: true,
		});
		const misread = refusalError(invalidInput("repo として読めません"));
		expect(misread).toMatchObject({
			message: "repo として読めません",
			final: false,
		});
	});
});
