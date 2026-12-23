import { describe, expect, it } from "vitest";
import { DEFAULT_CONVERSATION_MODEL, ToolRegistry } from "./tools";
import type { ConversationTool, ModelId } from "./types";

function tool(
	name: string,
	extra: { model?: ModelId; strict?: boolean } = {},
): ConversationTool<{ value: string }, string> {
	return {
		name,
		description: `${name} の説明`,
		inputSchema: {
			type: "object",
			properties: { value: { type: "string" } },
			required: ["value"],
		},
		...extra,
		run: async ({ value }) => value,
	};
}

describe("ToolRegistry", () => {
	it("登録した順に API の tool 定義を返し、strict は指定したものだけに付ける", () => {
		const registry = new ToolRegistry()
			.register(tool("reference"))
			.register(tool("list_pull_requests", { strict: true }));
		expect(registry.definitions()).toEqual([
			{
				name: "reference",
				description: "reference の説明",
				input_schema: tool("x").inputSchema,
			},
			{
				name: "list_pull_requests",
				description: "list_pull_requests の説明",
				input_schema: tool("x").inputSchema,
				strict: true,
			},
		]);
	});

	it("名前で引いた tool を実行できる", async () => {
		const registry = new ToolRegistry().register(tool("echo"));
		const context = {} as Parameters<ConversationTool["run"]>[1];
		await expect(
			registry.get("echo")?.run({ value: "a" }, context),
		).resolves.toBe("a");
		expect(registry.get("missing")).toBeUndefined();
	});

	it("同じ名前の tool と API が受け付けない名前は登録できない", () => {
		const registry = new ToolRegistry().register(tool("echo"));
		expect(() => registry.register(tool("echo"))).toThrow(/already/);
		expect(() => registry.register(tool("has space"))).toThrow(/must match/);
		expect(() => registry.register(tool(""))).toThrow(/must match/);
		expect(() => registry.register(tool("a".repeat(65)))).toThrow(/must match/);
	});

	describe("modelAfter", () => {
		const registry = new ToolRegistry()
			.register(tool("list_pull_requests"))
			.register(tool("explain", { model: "claude-sonnet-5-5" }))
			.register(tool("summarize", { model: "claude-opus-5-5" }));

		it("どの tool もモデルを指定しなければ既定のモデル", () => {
			expect(registry.modelAfter([])).toBe(DEFAULT_CONVERSATION_MODEL);
			expect(registry.modelAfter(["list_pull_requests"])).toBe(
				DEFAULT_CONVERSATION_MODEL,
			);
		});

		it("呼ばれた順で最初にモデルを指定した tool のモデル", () => {
			expect(registry.modelAfter(["list_pull_requests", "explain"])).toBe(
				"claude-sonnet-5-5",
			);
			expect(registry.modelAfter(["summarize", "explain"])).toBe(
				"claude-opus-5-5",
			);
		});

		it("既定のモデルは registry ごとに差し替えられる", () => {
			expect(
				new ToolRegistry("claude-sonnet-5-5")
					.register(tool("list_pull_requests"))
					.modelAfter(["list_pull_requests"]),
			).toBe("claude-sonnet-5-5");
		});

		it("登録されていない tool の名前は拒む", () => {
			expect(() => registry.modelAfter(["missing"])).toThrow(/not registered/);
		});
	});
});
