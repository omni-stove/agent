import { afterEach, describe, expect, it, vi } from "vitest";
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

const context = { user: alice } as ToolContext;

function setup(generate: ImageGenerator["generate"]) {
	const requests: ImageRequest[] = [];
	const stored: { key: string; data: string; contentType: string }[] = [];
	const store = new ImageRequestStore(threadDatabase(), () => 1000);
	const generator: ImageGenerator = {
		generate: async (request) => {
			requests.push(request);
			return generate(request);
		},
	};
	const tool = generateImageTool({
		generators: { character: generator, general: generator },
		bucket: {
			put: async (key, value, options) => {
				stored.push({
					key,
					data: new TextDecoder().decode(value),
					contentType: options.httpMetadata.contentType,
				});
			},
		},
		requests: store,
		newId: () => "0123456789abcdef",
	});
	return { tool, requests, stored, store };
}

const image =
	(mimeType = "image/png") =>
	async () => ({ data: new TextEncoder().encode("art"), mimeType });

afterEach(() => {
	vi.restoreAllMocks();
});

describe("generate_image の定義", () => {
	it("用途と描く内容が必須で、用途・目的・形は決まった値から選ぶ", () => {
		const [definition] = new ToolRegistry()
			.register(
				generateImageTool({
					generators: {},
					bucket: { put: async () => undefined },
					requests: { create: () => ({}) as never },
				}),
			)
			.definitions();
		const properties = definition.input_schema.properties as Record<
			string,
			{ enum?: string[] }
		>;
		expect(definition.input_schema.required).toEqual(["use", "description"]);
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
	it("目的が分かれば、目的の構図と形で描き、R2 に置いた画像をスレッドへの投稿として返す", async () => {
		const t = setup(image());
		const output = await t.tool.run(
			{
				use: "character",
				purpose: "turnaround",
				description: "a silver-haired knight",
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
		expect(t.stored).toEqual([
			{
				key: "generated-images/0123456789abcdef.png",
				data: "art",
				contentType: "image/png",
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
							key: "generated-images/0123456789abcdef.png",
							filename: "turnaround-01234567.png",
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
			status: "awaiting_purpose",
			requestedBy: alice,
		});
		expect(output).toEqual({
			status: "awaiting_purpose",
			use: "character",
			posts: [{ kind: "image_request", request }],
		});
	});

	it("用途にない目的は、分からないものとして扱う", async () => {
		const t = setup(image());
		const output = await t.tool.run(
			{ use: "character", purpose: "scenery", description: "a knight" },
			context,
		);
		expect(output.status).toBe("awaiting_purpose");
	});

	it("目的の無い用途は、構図を付けずにそのまま描く", async () => {
		const t = setup(image("image/jpeg"));
		const output = await t.tool.run(
			{ use: "general", description: "a cat", aspect: "portrait" },
			context,
		);
		expect(t.requests).toEqual([{ prompt: "a cat", aspect: "portrait" }]);
		expect(output.posts[0]).toMatchObject({
			kind: "images",
			text: "イラスト",
			images: [{ key: "generated-images/0123456789abcdef.jpg" }],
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

	it("サービスに断られたら内容を変えるよう、失敗したらやり直すよう答え、何も置かない", async () => {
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
		expect(refused.stored).toEqual([]);

		const failed = setup(async () => {
			throw new ImageGenerationError("failed", "down");
		});
		await expect(
			failed.tool.run({ use: "general", description: "x" }, context),
		).rejects.toThrow(
			"イラストを生成できませんでした。しばらくしてからやり直してください",
		);
	});
});
