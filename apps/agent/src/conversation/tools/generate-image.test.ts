import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_IMAGE_BYTES } from "../../images/draw";
import {
	ImageGenerationError,
	type ImageGenerator,
	type ImageRequest,
} from "../../images/generators";
import { ImageRequestStore } from "../../images/store";
import { alice, threadDatabase } from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type { ToolContext } from "../../types";
import { ToolError } from "../errors";
import { generateImageTool } from "./generate-image";

const context = { user: alice, locale: "ja" } as ToolContext;
const english = { user: alice, locale: "en" } as ToolContext;

function setup(generate: ImageGenerator["generate"]) {
	const requests: ImageRequest[] = [];
	const store = new ImageRequestStore(
		threadDatabase(),
		() => 1000,
		() => "ja",
	);
	const generator: ImageGenerator = {
		generate: async (request) => {
			requests.push(request);
			return generate(request);
		},
	};
	const tool = generateImageTool({
		generators: { character: generator, general: generator },
		requests: store,
		toEnglish: async (text) =>
			text === "銀髪の騎士" ? "a silver-haired knight" : text,
		newId: () => "0123456789abcdef",
	});
	return { tool, requests, store };
}

const image =
	(mimeType = "image/png") =>
	async () => ({ data: new TextEncoder().encode("art"), mimeType });

afterEach(() => {
	vi.restoreAllMocks();
});

describe("generate_image の定義", () => {
	it("必須の項目はなく、用途・目的・形は決まった値から選ぶ", () => {
		const [definition] = new ToolRegistry()
			.register(
				generateImageTool({
					generators: {},
					toEnglish: async (text) => text,
					requests: { create: () => ({}) as never },
				}),
			)
			.definitions();
		const properties = definition.input_schema.properties as Record<
			string,
			{ enum?: string[] }
		>;
		expect(definition.input_schema.required).toBeUndefined();
		expect(properties.use.enum).toEqual([
			"character",
			"background",
			"item",
			"general",
		]);
		expect(properties.purpose.enum).toEqual([
			"standing",
			"turnaround",
			"expressions",
			"icon",
			"scenery",
			"interior",
			"object",
			"object_views",
		]);
		expect(properties.aspect.enum).toEqual(["square", "portrait", "landscape"]);
	});
});

describe("generate_image", () => {
	it("目的が分かれば、目的の構図と形で描き、画像をスレッドへの投稿として返す", async () => {
		const t = setup(image());
		const output = await t.tool.run(
			{
				use: "character",
				purpose: "turnaround",
				description: "銀髪の騎士",
			},
			context,
		);

		expect(t.requests).toEqual([
			{
				prompt:
					"Character turnaround sheet. The same character shown full body from the front, the side and the back, side by side at the same scale, on a plain white background.\n\na silver-haired knight",
				aspect: "landscape",
			},
		]);
		expect(output).toEqual({
			status: "drawn",
			use: "character",
			posts: [
				{
					kind: "images",
					text: "三面図",
					images: [
						{
							data: new TextEncoder().encode("art"),
							filename: "turnaround-01234567.png",
							mimeType: "image/png",
						},
					],
				},
			],
		});
	});

	it("目的が分からなければ描かずに依頼を残し、目的を選ぶカードを返す", async () => {
		const t = setup(image());
		const output = await t.tool.run(
			{ use: "character", description: "a knight", aspect: "square" },
			context,
		);

		expect(t.requests).toEqual([]);
		const request = t.store.find(1);
		expect(request).toMatchObject({
			use: "character",
			description: "a knight",
			aspect: "square",
			purpose: null,
			status: "awaiting_details",
			requestedBy: alice,
		});
		expect(output).toEqual({
			status: "awaiting_details",
			use: "character",
			posts: [{ kind: "image_request", request, uses: ["character"] }],
		});
	});

	it("何も分からなくても、描ける用途から選ぶカードを返す", async () => {
		const t = setup(image());
		expect(await t.tool.run({}, context)).toMatchObject({
			status: "awaiting_details",
			use: null,
			posts: [
				{
					kind: "image_request",
					request: { use: null, purpose: null, description: null },
					uses: ["character", "general"],
				},
			],
		});
	});

	it("目的だけ分かれば、その用途と目的を入れて説明を聞くカードを返す", async () => {
		const t = setup(image());
		expect(await t.tool.run({ purpose: "turnaround" }, context)).toMatchObject({
			status: "awaiting_details",
			posts: [
				{
					request: {
						use: "character",
						purpose: "turnaround",
						description: null,
					},
				},
			],
		});
	});

	it("目的の無い用途でも、説明が無ければカードを返す", async () => {
		const t = setup(image());
		expect(await t.tool.run({ use: "general" }, context)).toMatchObject({
			status: "awaiting_details",
			use: "general",
		});
	});

	it("フォームの無い Discord では、説明が無ければ聞くよう返し、依頼を残さない", async () => {
		const t = setup(image());
		const discord = {
			user: { platform: "discord", userId: "D1" },
			locale: "ja",
		} as ToolContext;
		expect(await t.tool.run({ use: "character" }, discord)).toMatchObject({
			status: "needs_description",
		});
		expect(t.store.find(1)).toBeNull();
	});

	it("用途にない目的は、分からないものとして扱う", async () => {
		const t = setup(image());
		const output = await t.tool.run(
			{ use: "character", purpose: "scenery", description: "a knight" },
			context,
		);
		expect(output.status).toBe("awaiting_details");
	});

	it("目的の無い用途は、構図を付けずにそのまま描く", async () => {
		const t = setup(image("image/jpeg"));
		const output = await t.tool.run(
			{ use: "general", description: "a cat", aspect: "portrait" },
			context,
		);
		expect(t.requests).toEqual([{ prompt: "a cat", aspect: "portrait" }]);
		expect(output).toMatchObject({
			status: "drawn",
			posts: [
				{
					kind: "images",
					text: "イラスト",
					images: [
						{ filename: "general-01234567.jpg", mimeType: "image/jpeg" },
					],
				},
			],
		});
	});

	it("モデルが設定されていない用途は、設定を頼むよう答える", async () => {
		const t = setup(image());
		await expect(
			t.tool.run({ use: "item", description: "a sword" }, context),
		).rejects.toThrow(
			new ToolError(
				"アイテムの画像を描くモデルが設定されていません。管理者に IMAGE_MODELS の設定を頼んでください",
			),
		);
	});

	it("サービスに断られたら内容を変えるよう、失敗したらやり直すよう答える", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const refused = setup(async () => {
			throw new ImageGenerationError("refused", "blocked");
		});
		await expect(
			refused.tool.run(
				{ use: "character", purpose: "standing", description: "x" },
				context,
			),
		).rejects.toThrow(
			"立ち絵の生成を画像生成サービスに断られました。内容を変えて頼んでください",
		);

		const tooLarge = setup(async () => ({
			data: new Uint8Array(MAX_IMAGE_BYTES + 1),
			mimeType: "image/png",
		}));
		await expect(
			tooLarge.tool.run({ use: "general", description: "x" }, context),
		).rejects.toThrow(ToolError);

		const failed = setup(async () => {
			throw new ImageGenerationError("failed", "down");
		});
		await expect(
			failed.tool.run({ use: "general", description: "x" }, context),
		).rejects.toThrow(
			"イラストを生成できませんでした。しばらくしてからやり直してください",
		);
	});

	it("英語のスレッドでは、画像の見出しと失敗の文を英語で返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect(
			await setup(image()).tool.run(
				{ use: "character", purpose: "turnaround", description: "x" },
				english,
			),
		).toMatchObject({ posts: [{ kind: "images", text: "Turnaround sheet" }] });

		await expect(
			setup(image()).tool.run({ use: "item", description: "x" }, english),
		).rejects.toThrow(
			new ToolError(
				"No model is set up to draw item images. Ask an admin to set IMAGE_MODELS",
			),
		);
		const none = generateImageTool({
			generators: {},
			toEnglish: async (text) => text,
			requests: { create: () => ({}) as never },
		});
		await expect(none.run({}, english)).rejects.toThrow(
			new ToolError(
				"No model is set up to draw images. Ask an admin to set IMAGE_MODELS",
			),
		);

		const refused = setup(async () => {
			throw new ImageGenerationError("refused", "blocked");
		});
		await expect(
			refused.tool.run(
				{ use: "character", purpose: "standing", description: "x" },
				english,
			),
		).rejects.toThrow(
			"The image service refused to generate the standing art. Change what to draw and ask again",
		);
		const failed = setup(async () => {
			throw new ImageGenerationError("failed", "down");
		});
		await expect(
			failed.tool.run({ use: "general", description: "x" }, english),
		).rejects.toThrow(
			"Could not generate the illustration. Try again in a little while",
		);
	});
});
