import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import { MAX_IMAGE_BYTES } from "../../images/draw";
import {
	ImageGenerationError,
	type ImageGenerator,
	type ImageRequest,
} from "../../images/generators";
import { ImageReferenceError } from "../../images/references";
import { ImageRequestStore } from "../../images/store";
import { D1ImageTemplateStore } from "../../images/templates";
import { ThreadImageStore } from "../../images/thread-images";
import { alice, threadDatabase } from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type { ToolContext } from "../../types";
import { ToolError, toolErrorMessage } from "../errors";
import { generateImageTool } from "./generate-image";

const context = {
	timeZone: "Asia/Tokyo",
	user: alice,
	locale: "ja",
	files: [] as ToolContext["files"],
} as ToolContext;
const english = {
	timeZone: "Asia/Tokyo",
	user: alice,
	locale: "en",
	files: [] as ToolContext["files"],
} as ToolContext;

function setup(
	generate: ImageGenerator["generate"],
	references?: ImageGenerator["references"],
) {
	const requests: ImageRequest[] = [];
	const run = threadDatabase();
	const store = new ImageRequestStore(
		run,
		() => 1000,
		() => "ja",
	);
	const images = new ThreadImageStore(run, () => 1000);
	images.add(
		[{ name: "k.png", mimeType: "image/png", size: 1, url: "", fileId: "F1" }],
		{ use: "character", caption: "銀髪の騎士" },
	);
	const templates = new D1ImageTemplateStore(
		fakeD1().db,
		{ platform: "slack", channelId: "C0DEV" },
		() => 1000,
	);
	const generator: ImageGenerator = {
		...(references === undefined ? {} : { references }),
		generate: async (request) => {
			requests.push(request);
			return generate(request);
		},
	};
	const tool = generateImageTool({
		generators: { character: generator, general: generator },
		requests: store,
		writePrompt: async ({ description, template }) =>
			[
				description === "銀髪の騎士" ? "a silver-haired knight" : description,
				...(template === null ? [] : [template]),
			].join("\n\n"),
		images,
		loadReference: async () => ({
			data: new Uint8Array([7]),
			mimeType: "image/png",
		}),
		templates,
		newId: () => "0123456789abcdef",
	});
	return { tool, requests, store, images, templates };
}

const image =
	(mimeType = "image/png") =>
	async () => ({ data: new TextEncoder().encode("art"), mimeType });

/** What the conversation does with the {@link ToolError} `promise` rejects with. */
async function told(promise: Promise<unknown>) {
	const error = await promise.catch((thrown: unknown) => thrown);
	expect(error).toBeInstanceOf(ToolError);
	return toolErrorMessage(error, "ja");
}

/** `told` for `message`, posted to the thread as is. */
const postedAsIs = (message: string) => ({
	message,
	expected: true,
	final: true,
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("generate_image の定義", () => {
	it("必須の項目はなく、用途・目的・形は決まった値から選ぶ", () => {
		const [definition] = new ToolRegistry()
			.register(
				generateImageTool({
					generators: {},
					writePrompt: async ({ description }) => description,
					requests: {
						create: () => ({}) as never,
						recordDrawn: () => ({}) as never,
					},
					images: { find: () => null, idsOf: () => [] },
					templates: {
						find: async () => null,
						list: async () => [],
						findDefault: async () => null,
					},
					loadReference: async () => {
						throw new Error("not used");
					},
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
		expect(properties.aspect.enum).toEqual(["square", "portrait", "landscape"]);
	});
});

describe("generate_image", () => {
	it("テンプレートが 1 件も無ければ、説明だけで描き、画像をスレッドへの投稿として返す", async () => {
		const t = setup(image());
		expect(
			await t.tool.run(
				{ use: "character", description: "銀髪の騎士" },
				context,
			),
		).toEqual({
			status: "drawn",
			use: "character",
			posts: [
				{
					kind: "images",
					use: "character",
					caption: "銀髪の騎士",
					images: [
						{
							data: new TextEncoder().encode("art"),
							filename: "character-01234567.png",
							mimeType: "image/png",
						},
					],
					request: expect.objectContaining({
						status: "drawn",
						prompt: "a silver-haired knight",
						requestedBy: context.user,
					}),
				},
			],
		});
		expect(t.requests).toEqual([
			{ prompt: "a silver-haired knight", aspect: "portrait" },
		]);
	});

	it("何も分からなくても、描ける用途から選ぶカードを返す", async () => {
		const t = setup(image());
		expect(await t.tool.run({}, context)).toMatchObject({
			status: "awaiting_details",
			use: "general",
			posts: [
				{
					kind: "image_request",
					request: { use: null, template: null, description: null },
				},
			],
		});
	});

	it("用途だけ分かっていてカードを返す", async () => {
		const t = setup(image());
		expect(await t.tool.run({ use: "general" }, context)).toMatchObject({
			status: "awaiting_details",
			use: "general",
		});
	});

	it("Discord でも、説明が無ければカードを返す", async () => {
		const t = setup(image());
		expect(
			await t.tool.run(
				{},
				{ ...context, user: { platform: "discord", userId: "D1" } },
			),
		).toMatchObject({ status: "awaiting_details" });
	});

	it("言われた形で描く", async () => {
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
					images: [
						{ filename: "general-01234567.jpg", mimeType: "image/jpeg" },
					],
				},
			],
		});
	});

	it("モデルが設定されていない用途は、設定を頼むよう答える", async () => {
		const t = setup(image());
		expect(
			await told(t.tool.run({ use: "item", description: "a sword" }, context)),
		).toEqual(
			postedAsIs(
				"アイテムの画像を描くモデルが設定されていません。管理者に IMAGE_MODELS の設定を頼んでください",
			),
		);
	});

	it("サービスに断られたら内容を変えるよう、失敗したらやり直すよう答える", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const refused = setup(async () => {
			throw new ImageGenerationError("refused", "blocked");
		});
		expect(
			await told(
				refused.tool.run({ use: "character", description: "x" }, context),
			),
		).toEqual(
			postedAsIs(
				"キャラクターの生成を画像生成サービスに断られました。内容を変えて頼んでください",
			),
		);

		const tooLarge = setup(async () => ({
			data: new Uint8Array(MAX_IMAGE_BYTES + 1),
			mimeType: "image/png",
		}));
		expect(
			await told(
				tooLarge.tool.run({ use: "general", description: "x" }, context),
			),
		).toMatchObject({ final: true });

		const failed = setup(async () => {
			throw new ImageGenerationError("failed", "down");
		});
		expect(
			await told(
				failed.tool.run({ use: "general", description: "x" }, context),
			),
		).toEqual(
			postedAsIs(
				"イラストを生成できませんでした。しばらくしてからやり直してください",
			),
		);
	});

	it("英語のスレッドでは、失敗の文を英語で返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect(
			await setup(image()).tool.run(
				{ use: "character", description: "x" },
				english,
			),
		).toMatchObject({ posts: [{ kind: "images", use: "character" }] });

		await expect(
			setup(image()).tool.run({ use: "item", description: "x" }, english),
		).rejects.toThrow(
			new ToolError(
				"No model is set up to draw item images. Ask an admin to set IMAGE_MODELS",
				{ final: true },
			),
		);
		const none = generateImageTool({
			generators: {},
			writePrompt: async ({ description }) => description,
			requests: {
				create: () => ({}) as never,
				recordDrawn: () => ({}) as never,
			},
			images: { find: () => null, idsOf: () => [] },
			templates: {
				find: async () => null,
				list: async () => [],
				findDefault: async () => null,
			},
			loadReference: async () => {
				throw new Error("not used");
			},
		});
		await expect(none.run({}, english)).rejects.toThrow(
			new ToolError(
				"No model is set up to draw images. Ask an admin to set IMAGE_MODELS",
				{ final: true },
			),
		);

		const refused = setup(async () => {
			throw new ImageGenerationError("refused", "blocked");
		});
		await expect(
			refused.tool.run({ use: "character", description: "x" }, english),
		).rejects.toThrow(
			"The image service refused to generate the character. Change what to draw and ask again",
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

describe("generate_image の参照画像", () => {
	const subject = [{ image: 1, role: "subject" as const }];
	const edit = [{ image: 1, role: "edit" as const }];

	it("参照画像とその使い方を、テンプレートと一緒にモデルへ渡す", async () => {
		const t = setup(image(), { max: 4 });
		await t.tool.run(
			{ use: "character", description: "a knight", references: subject },
			context,
		);
		expect(t.requests).toMatchObject([
			{
				aspect: "portrait",
				references: [{ data: new Uint8Array([7]), mimeType: "image/png" }],
			},
		]);
		expect(t.requests[0].prompt).toMatch(
			/^Reference images, in order:\n1\. the subject[\s\S]*a knight$/,
		);
	});

	it("修正はテンプレートを聞かず、元の用途のモデルで、構図を付けず元の形のまま描く", async () => {
		const t = setup(image(), { max: 4 });
		expect(
			await t.tool.run(
				{ description: "shorter hair", references: edit },
				context,
			),
		).toMatchObject({ status: "drawn", use: "character" });
		expect(t.requests[0].aspect).toBeNull();
		expect(t.requests[0].prompt).not.toContain("standing art");
	});

	it("直す内容の無い修正は、Slack でもフォームを出さずに聞く", async () => {
		const t = setup(image(), { max: 4 });
		expect(await t.tool.run({ references: edit }, context)).toMatchObject({
			status: "needs_description",
			next: expect.stringContaining("「どこを変えますか？」"),
		});
	});

	it("英語のスレッドでは、参照画像を断る理由を英語で返す", async () => {
		await expect(
			setup(image()).tool.run(
				{ use: "character", description: "x", references: subject },
				english,
			),
		).rejects.toThrow(
			"The model that draws the character can't use reference images",
		);
	});

	it("内容を待つ間も参照画像を残す", async () => {
		const t = setup(image(), { max: 4 });
		await t.tool.run({ use: "character", references: subject }, context);
		expect(t.store.find(1)?.references).toEqual(subject);
	});

	it("参照画像を使えないモデル、多すぎる枚数、スレッドに無い画像は、描かずに断る", async () => {
		const run = (
			support: ImageGenerator["references"],
			references: { image: number; role: "subject" | "edit" }[],
		) =>
			setup(image(), support).tool.run(
				{ use: "character", description: "x", references },
				context,
			);
		expect(await told(run(undefined, subject))).toEqual(
			postedAsIs(
				"キャラクターを描くモデルは参照画像を使えません。管理者に IMAGE_MODELS で参照画像用のモデル（<用途>+ref）の設定を頼んでください",
			),
		);
		expect(await told(run({ max: 1 }, [...subject, ...subject]))).toEqual(
			postedAsIs("キャラクターを描くモデルが使える参照画像は 1 枚までです"),
		);
		expect(await told(run({ max: 1, roles: ["edit"] }, subject))).toMatchObject(
			{ final: true },
		);
		expect(await told(run({ max: 4 }, [{ image: 9, role: "edit" }]))).toEqual({
			message:
				"9 番の画像はこのスレッドにありません。参照する画像をもう一度投稿してください",
			expected: true,
			final: false,
		});
	});

	it("参照画像を読めなければ、理由をそのまま投稿させる", async () => {
		const tool = generateImageTool({
			generators: { general: { references: { max: 4 }, generate: image() } },
			writePrompt: async ({ description }) => description,
			requests: {
				create: () => ({}) as never,
				recordDrawn: () => ({}) as never,
			},
			images: setup(image()).images,
			templates: {
				find: async () => null,
				list: async () => [],
				findDefault: async () => null,
			},
			loadReference: async () => {
				throw new ImageReferenceError("画像をダウンロードできませんでした");
			},
		});

		expect(
			await told(
				tool.run(
					{ use: "general", description: "x", references: subject },
					context,
				),
			),
		).toEqual(postedAsIs("画像をダウンロードできませんでした"));
	});
});

describe("generate_image の、まだ貼られていない参照画像", () => {
	const input = {
		use: "character" as const,
		description: "x",
		wants_reference: true,
	};

	it("Slack では内容が揃っていてもカードを出し、投稿の画像も候補に残す", async () => {
		const t = setup(image(), { max: 2 });
		const posted = {
			name: "p.png",
			mimeType: "image/png",
			size: 1,
			url: "https://files.slack.com/p.png",
		};
		t.images.add([posted]);
		expect(
			await t.tool.run(input, { ...context, files: [posted] }),
		).toMatchObject({ status: "awaiting_details" });
		expect(t.store.find(1)).toMatchObject({
			references: [],
			offeredImages: [2],
		});
		expect(t.requests).toEqual([]);
	});

	it("ファイルを受けないチャットでは、投稿してもらう", async () => {
		const t = setup(image(), { max: 2 });
		expect(
			await t.tool.run(input, {
				...context,
				user: { platform: "teams", userId: "T1" },
			}),
		).toMatchObject({ status: "needs_reference" });
	});

	it("モデルが参照画像を使えなければ、カードを出さずに断る", async () => {
		const t = setup(image());
		await expect(t.tool.run(input, context)).rejects.toThrow(ToolError);
		expect(t.store.find(1)).toBeNull();
	});
});

describe("generate_image の、使い方の決まっていない投稿の画像", () => {
	const input = { use: "character" as const, description: "x" };
	const posted = {
		name: "p.png",
		mimeType: "image/png",
		size: 1,
		url: "https://files.slack.com/p.png",
	};
	function post(references?: ImageGenerator["references"]) {
		const t = setup(image(), references);
		t.images.add([posted]);
		return t;
	}
	const withFile = { ...context, files: [posted] };

	it("内容が揃っていても描かず、フォームで使い方を聞く", async () => {
		const t = post({ max: 2 });
		expect(await t.tool.run(input, withFile)).toMatchObject({
			status: "awaiting_details",
		});
		expect(t.store.find(1)).toMatchObject({ offeredImages: [2] });
		expect(t.requests).toEqual([]);
	});

	it("Discord でもフォームで聞き、並べきれない数と修正ではスレッドで聞く", async () => {
		const t = post({ max: 4 });
		const discord = {
			...withFile,
			user: { platform: "discord", userId: "D1" },
		} as ToolContext;
		expect(await t.tool.run(input, discord)).toMatchObject({
			status: "awaiting_details",
		});
		const files = [1, 2, 3].map((n) => ({
			...posted,
			url: `${posted.url}?${n}`,
		}));
		t.images.add(files);
		for (const call of [input, {}]) {
			expect(await t.tool.run(call, { ...discord, files })).toMatchObject({
				status: "needs_roles",
			});
		}
		expect(
			await t.tool.run(
				{ description: "x", references: [{ image: 1, role: "edit" }] },
				withFile,
			),
		).toMatchObject({ status: "needs_roles" });
		expect(
			await t.tool.run({ ...input, wants_reference: true }, discord),
		).toMatchObject({ status: "needs_reference" });
		expect(
			await t.tool.run(
				{ ...input, wants_reference: true },
				{ ...discord, files: [] },
			),
		).toMatchObject({ status: "awaiting_details" });
		expect(t.requests).toEqual([]);
	});

	it("使い方が全部決まっていれば、すぐ描く", async () => {
		const t = post({ max: 2 });
		const output = await t.tool.run(
			{ ...input, references: [{ image: 2, role: "subject" }] },
			withFile,
		);
		expect(output.status).toBe("drawn");
		expect(output).not.toHaveProperty("next");
	});

	it("参照画像を使えないモデルなら描き、使わなかったと伝えさせる", async () => {
		expect(await post().tool.run(input, withFile)).toMatchObject({
			status: "drawn",
			next: expect.stringContaining("not used"),
		});
	});
});

describe("generate_image の template", () => {
	const banner = {
		name: "バナー",
		use: "character",
		description: "flat, blue",
		aspect: "landscape",
	} as const;

	it("用途・目的・形はテンプレートから取り、説明は投稿とテンプレートを合わせて描く", async () => {
		const t = setup(image());
		await t.templates.create(banner, alice);
		expect(
			await t.tool.run({ template: "バナー", description: "a cat" }, context),
		).toMatchObject({ status: "drawn", use: "character" });
		expect(t.requests).toEqual([
			{
				prompt: "a cat\n\nflat, blue",
				aspect: "landscape",
			},
		]);
	});

	it("投稿が言った形はテンプレートより優先し、用途は名前を挙げたテンプレートのものにする", async () => {
		const t = setup(image());
		await t.templates.create(banner, alice);
		expect(
			await t.tool.run(
				{
					template: "バナー",
					use: "general",
					description: "a cat",
					aspect: "square",
				},
				context,
			),
		).toMatchObject({ use: "character" });
		expect(t.requests).toEqual([
			{ prompt: "a cat\n\nflat, blue", aspect: "square" },
		]);
	});

	it("何を描くかが無ければ描かず、投稿が言ったことだけを残し、テンプレートを選んだ状態のカードを返す", async () => {
		const t = setup(image());
		await t.templates.create(banner, alice);
		expect(await t.tool.run({ template: "バナー" }, context)).toMatchObject({
			status: "awaiting_details",
			posts: [
				{
					request: {
						use: null,
						description: null,
						aspect: null,
						template: "バナー",
					},
				},
			],
		});
		expect(t.requests).toEqual([]);
	});

	it("画像の修正では、テンプレートの説明だけを使い、用途と形は元の画像のままにする", async () => {
		const t = setup(image(), { max: 4 });
		await t.templates.create({ ...banner, use: "general" }, alice);
		expect(
			await t.tool.run(
				{ template: "バナー", references: [{ image: 1, role: "edit" }] },
				context,
			),
		).toMatchObject({ status: "drawn", use: "character" });
		expect(t.requests[0]?.aspect).toBe(null);
		expect(t.requests[0]?.prompt).toContain("flat, blue");
	});

	it("名前もデフォルトも無ければ、内容が揃っていても選ぶカードを返し、使わないと言われたら描く", async () => {
		const t = setup(image());
		await t.templates.create(banner, alice);
		const input = { use: "general", description: "a cat" } as const;
		expect(await t.tool.run(input, context)).toMatchObject({
			status: "awaiting_details",
			posts: [{ request: { description: "a cat", template: null } }],
		});
		expect(t.requests).toEqual([]);
		await t.tool.run({ ...input, without_template: true }, context);
		expect(t.requests[0]?.prompt).toBe("a cat");
	});

	it("チャンネルのデフォルトがあれば、名前を挙げなくてもそれで描く。修正には使わない", async () => {
		const t = setup(image(), { max: 4 });
		await t.templates.create(banner, alice);
		await t.templates.setDefault("バナー", alice);
		expect(
			await t.tool.run({ use: "general", description: "a cat" }, context),
		).toMatchObject({ status: "drawn", template: "バナー" });
		expect(t.requests[0]?.prompt).toBe("a cat\n\nflat, blue");
		await t.tool.run(
			{
				description: "make it red",
				references: [{ image: 1, role: "edit" }],
			},
			context,
		);
		expect(t.requests[1]?.prompt).not.toContain("flat, blue");
	});

	it("無い名前なら、テンプレートの名前をモデルに返す", async () => {
		const t = setup(image());
		await t.templates.create(banner, alice);
		expect(
			await told(
				t.tool.run({ template: "ロゴ", description: "a cat" }, context),
			),
		).toEqual({
			message: expect.stringContaining("あるのは 「バナー」"),
			expected: true,
			final: false,
		});
		expect(t.requests).toEqual([]);
	});
});
