import { describe, expect, it } from "vitest";
import { featureDocs, taggedBlocks } from "./feature-docs";

describe("taggedBlocks", () => {
	it("@feature の付いた JSDoc だけを、コードを呼ぶ人向けのタグと記法を除いて取り出す", () => {
		const source = [
			"/** Wiring. */",
			"export function wire(): void {}",
			"",
			"/**",
			" * Reads the thread with {@link Reader}.",
			" *",
			" * - Cut at 100 posts.",
			" *",
			" * @param deps `reader` reads it.",
			" *   Tests pass a fake.",
			" * @returns The posts.",
			" * @throws {ToolError} When it is gone.",
			" * @feature task, reminder",
			" */",
			"export function read(): void {}",
		].join("\n");
		expect(taggedBlocks(source)).toEqual([
			{
				tools: ["task", "reminder"],
				constant: null,
				text: "Reads the thread with `Reader`.\n\n- Cut at 100 posts.\nResult: The posts.\nRefused or failed: When it is gone.",
			},
		]);
	});
});

describe("featureDocs", () => {
	const tool = (text: string) =>
		`/**\n * ${text}\n *\n * @feature task\n */\nexport function tool() {\n\treturn {\n\t\tname: "task",\n\t};\n}\n`;
	const TASK = "conversation/tools/task.ts";

	it("どのファイルにある印付きの JSDoc も集め、tool を作るファイルのものを先に並べる", () => {
		const docs = featureDocs(
			new Map([
				["bookings/job.ts", "/**\n * The job.\n *\n * @feature task\n */"],
				[TASK, tool("The tool.")],
				["google/http.ts", "/** HTTP. */\nexport const c = 1;"],
			]),
		);
		expect(docs).toEqual({ task: ["The tool.", "The job."] });
	});

	it("名前の出た定数の値を、その値が使う定数とコメントも含めて添える", () => {
		const docs = featureDocs(
			new Map([
				[
					TASK,
					`// Kept short.\nconst MAX_MS = 2 * DAY_MS;\nconst DAY_MS = 86_400_000;\n${tool("At most {@link MAX_MS} and `MAX_PEOPLE`.")}`,
				],
				["limits.ts", "/** Of one task. */\nexport const MAX_PEOPLE = 20;"],
				["other.ts", "const DAY_MS = 1;"],
			]),
		);
		expect(docs.task).toEqual([
			"At most `MAX_MS` and `MAX_PEOPLE`.\n\nMAX_MS = 2 * DAY_MS (Kept short.)\nDAY_MS = 86_400_000\nMAX_PEOPLE = 20 (Of one task.)",
		]);
	});

	it("定数に印を付ければ、その値を添える", () => {
		const docs = featureDocs(
			new Map([
				[TASK, tool("The tool.")],
				[
					"limits.ts",
					"/**\n * How many.\n *\n * @feature task\n */\nexport const MAX = 3;",
				],
			]),
		);
		expect(docs.task?.[1]).toBe("How many.\n\nMAX = 3 (How many.)");
	});

	it("無い tool の印や、どのファイルのものか決まらない定数があれば止まる", () => {
		expect(() =>
			featureDocs(new Map([["a.ts", "/**\n * A.\n *\n * @feature gone\n */"]])),
		).toThrow("gone");
		expect(() =>
			featureDocs(
				new Map([
					[TASK, tool("At most {@link MAX}.")],
					["a.ts", "const MAX = 1;"],
					["b.ts", "const MAX = 2;"],
				]),
			),
		).toThrow("a.ts, b.ts");
	});
});
