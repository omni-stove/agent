import { describe, expect, it } from "vitest";
import { DEFAULT_CONVERSATION_MODEL } from "../tools";
import { estimateCostUsd, MODEL_PRICES, priceOf } from "./pricing";

describe("priceOf", () => {
	it("日付付きの ID も別名の単価で引ける", () => {
		expect(priceOf("claude-haiku-4-5-20251001")).toEqual(
			MODEL_PRICES["claude-haiku-4-5"],
		);
	});

	it("会話の既定のモデルの単価がある", () => {
		expect(priceOf(DEFAULT_CONVERSATION_MODEL)).not.toBe(null);
	});

	it("知らないモデルは null", () => {
		expect(priceOf("claude-unknown-9")).toBe(null);
	});
});

describe("estimateCostUsd", () => {
	it("入力・出力・キャッシュの読み書きをそれぞれの単価で足す", () => {
		const cost = estimateCostUsd({
			model: "claude-sonnet-4-5",
			inputTokens: 1_000_000,
			outputTokens: 100_000,
			cacheReadTokens: 1_000_000,
			cacheWriteTokens: 1_000_000,
		});
		// 3 + 1.5 + 0.3 + 3.75
		expect(cost).toBeCloseTo(8.55, 10);
	});

	it("cache read はモデルごとの倍率で数える", () => {
		const cost = estimateCostUsd({
			model: "claude-sonnet-5-5",
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 1_000_000,
			cacheWriteTokens: 0,
		});
		// 2 × 0.05
		expect(cost).toBeCloseTo(0.1, 10);
	});

	it("Web 検索は1回 0.01 ドルで足す", () => {
		const cost = estimateCostUsd({
			model: "claude-haiku-5-5",
			inputTokens: 1_000_000,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			webSearchRequests: 3,
		});
		// 0.1 + 3 × 0.01
		expect(cost).toBeCloseTo(0.13, 10);
	});

	it("トークンが無ければ 0", () => {
		expect(
			estimateCostUsd({
				model: "claude-haiku-4-5",
				inputTokens: 0,
				outputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			}),
		).toBe(0);
	});

	it("単価の分からないモデルは null", () => {
		expect(
			estimateCostUsd({
				model: "claude-unknown-9",
				inputTokens: 10,
				outputTokens: 10,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
			}),
		).toBe(null);
	});
});
