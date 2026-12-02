import { describe, expect, it } from "vitest";
import { imageGeneratorsFrom, parseImageModels } from "./models";

describe("parseImageModels", () => {
	it("未設定や空ならどの種類にもモデルを決めない", () => {
		expect(parseImageModels(undefined)).toEqual({ models: {}, invalid: [] });
		expect(parseImageModels(" , ")).toEqual({ models: {}, invalid: [] });
	});

	it("種類ごとのモデルを読み、名指ししない種類には default を当てる", () => {
		expect(
			parseImageModels(
				" default=openai:gpt-image-2 , character=modelslab:anime-xl, background=fal:fal-ai/flux/dev",
			).models,
		).toEqual({
			character: { provider: "modelslab", model: "anime-xl" },
			background: { provider: "fal", model: "fal-ai/flux/dev" },
			item: { provider: "openai", model: "gpt-image-2" },
			general: { provider: "openai", model: "gpt-image-2" },
		});
	});

	it("default が無ければ名指しした種類だけにモデルを決める", () => {
		expect(
			parseImageModels("item=gemini:gemini-3.1-flash-image").models,
		).toEqual({
			item: { provider: "gemini", model: "gemini-3.1-flash-image" },
		});
	});

	it("モデル名の中の : は区切りとみなさず、同じ種類は後の項目を使う", () => {
		expect(
			parseImageModels("general=fal:a:b, general=fal:owner/app:v2").models
				.general,
		).toEqual({ provider: "fal", model: "owner/app:v2" });
	});

	it("読めない項目は理由を添えて invalid に分け、他の項目は読む", () => {
		const { models, invalid } = parseImageModels(
			"portrait=openai:x, item=midjourney:v7, character=openai:, background, toString=openai:x, general=openai:ok",
		);
		expect(models).toEqual({ general: { provider: "openai", model: "ok" } });
		expect(invalid).toEqual([
			"portrait=openai:x (no use portrait)",
			"item=midjourney:v7 (no provider midjourney)",
			"character=openai: (no model)",
			"background (not <use>=<provider>:<model>)",
			"toString=openai:x (no use toString)",
		]);
	});
});

describe("imageGeneratorsFrom", () => {
	it("API key のあるプロバイダの種類だけ生成器を作り、key の無いものを知らせる", () => {
		const { generators, problems } = imageGeneratorsFrom({
			IMAGE_MODELS:
				"default=openai:gpt-image-2, character=fal:fal-ai/flux/dev, oops",
			OPENAI_API_KEY: "sk-1",
		});
		expect(Object.keys(generators)).toEqual(["background", "item", "general"]);
		expect(problems).toEqual([
			"oops (not <use>=<provider>:<model>)",
			"FAL_KEY is not set for fal",
		]);
	});
});
