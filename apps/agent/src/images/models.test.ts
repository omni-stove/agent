import { describe, expect, it } from "vitest";
import { imageGeneratorsFrom, parseImageModels } from "./models";

describe("parseImageModels", () => {
	it("未設定や空ならどの種類にもモデルを決めない", () => {
		const none = { models: {}, referenceModels: {}, invalid: [] };
		expect(parseImageModels(undefined)).toEqual(none);
		expect(parseImageModels(" , ")).toEqual(none);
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

describe("参照画像用のモデル", () => {
	it("+ref の付いた項目は参照画像用に分けて読む", () => {
		const { models, referenceModels, invalid } = parseImageModels(
			"general=fal:a, default+ref=fal:b/edit, item+ref=openai:c, oops+ref=openai:d",
		);
		expect(models).toEqual({ general: { provider: "fal", model: "a" } });
		expect(referenceModels).toMatchObject({
			general: { provider: "fal", model: "b/edit" },
			item: { provider: "openai", model: "c" },
		});
		expect(invalid).toEqual(["oops+ref=openai:d (no use oops)"]);
	});

	it("参照画像を使えるかは、参照画像用のモデルで決まる", () => {
		const { generators } = imageGeneratorsFrom({
			IMAGE_MODELS:
				"default=fal:fal-ai/flux/dev, character+ref=openai:gpt-image-2",
			FAL_KEY: "f",
			OPENAI_API_KEY: "sk-1",
		});
		expect(generators.character?.references).toBeDefined();
		expect(generators.general?.references).toBeUndefined();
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
