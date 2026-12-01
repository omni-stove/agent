import { describe, expect, it } from "vitest";
import { DocumentWriteError } from "../documents/types";
import { ReferenceReadError } from "../references/types";
import { INTERNAL_TOOL_ERROR, ToolError, toolErrorMessage } from "./errors";

describe("toolErrorMessage", () => {
	it.each([
		new ToolError("ツールの理由"),
		new ReferenceReadError("読めない理由"),
		new DocumentWriteError("作れない理由"),
	])("$name の理由はそのまま伝える", (error) => {
		expect(toolErrorMessage(error)).toEqual({
			message: error.message,
			expected: true,
		});
	});

	it("理由を持たないエラーは内部エラーとして伝える", () => {
		expect(toolErrorMessage(new Error("D1 down"))).toEqual({
			message: INTERNAL_TOOL_ERROR,
			expected: false,
		});
	});
});
