import { describe, expect, it } from "vitest";
import { docsOf, featureDocs } from "./feature-docs";

describe("docsOf", () => {
	it("JSDoc を宣言の行と並べ、上限などの定数をコメントと値つきで取り出す", () => {
		const docs = docsOf(
			[
				"// An hour of talk fits.",
				"const MAX_LENGTH = 60_000;",
				"",
				"/**",
				" * Reads the thread.",
				" *",
				" * Cut at 100 posts.",
				" */",
				"export function read(): void {",
				'\tconst inner = "x";',
				"}",
				"export const NAMES = [1];",
			].join("\n"),
		);
		expect(docs).toBe(
			"export function read(): void\nReads the thread.\n\nCut at 100 posts.\n\nMAX_LENGTH = 60_000\nAn hour of talk fits.",
		);
	});
});

describe("featureDocs", () => {
	const tool = (imports: string) =>
		`${imports}\n/** The tool. */\nexport function tool() {\n\treturn {\n\t\tname: "task",\n\t};\n}\n`;

	it("tool のファイル、そこから辿れる tools のファイル、その外の直接の import と、渡された部品を集める", () => {
		const docs = featureDocs(
			new Map([
				[
					"conversation/tools/task.ts",
					tool(
						'import { a } from "./task-input";\nimport { t } from "../../types";',
					),
				],
				[
					"conversation/tools/task-input.ts",
					'import { b } from "../../google/tasks";\n/** Input. */\nexport const a = 1;',
				],
				[
					"google/tasks.ts",
					'import { c } from "./http";\n/** Tasks. */\nexport const b = 1;',
				],
				["google/http.ts", "/** HTTP. */\nexport const c = 1;"],
				["google/extra.ts", "/** Extra. */\nexport const d = 1;"],
				["types.ts", "/** Shared. */\nexport type t = 1;"],
			]),
			{ task: ["google/extra.ts"] },
		);
		expect(docs.tools).toEqual({
			task: [
				"conversation/tools/task.ts",
				"conversation/tools/task-input.ts",
				"google/tasks.ts",
				"google/extra.ts",
			],
		});
		expect(docs.files["google/extra.ts"]).toContain("Extra.");
	});

	it("無くなったファイルや tool を指していれば止まる", () => {
		const sources = new Map([["conversation/tools/task.ts", tool("")]]);
		expect(() => featureDocs(sources, { task: ["gone.ts"] })).toThrow(
			"gone.ts",
		);
		expect(() => featureDocs(sources, { gone: [] })).toThrow("gone");
	});
});
