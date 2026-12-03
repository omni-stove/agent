import { describe, expect, it } from "vitest";
import { ImageGenerationError, imageGenerator } from "./generators";

interface Call {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: unknown;
}

/** A `fetch` that answers each call with the next of `answers`, recording the calls. */
function fakeFetch(answers: (() => Response)[]) {
	const calls: Call[] = [];
	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push({
			url: String(input),
			method: init?.method ?? "GET",
			headers: Object.fromEntries(new Headers(init?.headers).entries()),
			body:
				init?.body === undefined ? undefined : JSON.parse(String(init.body)),
		});
		const answer = answers.shift();
		if (answer === undefined) {
			throw new Error(`unexpected call to ${String(input)}`);
		}
		return answer();
	}) as typeof globalThis.fetch;
	return { fetch, calls };
}

const json =
	(body: unknown, status = 200) =>
	() =>
		new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		});
const png =
	(text: string, type = "image/png") =>
	() =>
		new Response(new TextEncoder().encode(text), {
			headers: { "content-type": type },
		});
const decoded = (data: Uint8Array) => new TextDecoder().decode(data);

describe("openai", () => {
	it("形に合う size で生成を頼み、base64 の画像を返す", async () => {
		const { fetch, calls } = fakeFetch([
			json({ data: [{ b64_json: btoa("art") }] }),
		]);
		const image = await imageGenerator("openai", {
			apiKey: "sk-1",
			model: "gpt-image-2",
			fetch,
		}).generate({ prompt: "a knight", aspect: "portrait" });

		expect(decoded(image.data)).toBe("art");
		expect(image.mimeType).toBe("image/png");
		expect(calls[0].url).toBe("https://api.openai.com/v1/images/generations");
		expect(calls[0].headers.authorization).toBe("Bearer sk-1");
		expect(calls[0].body).toMatchObject({
			model: "gpt-image-2",
			prompt: "a knight",
			size: "1024x1536",
			n: 1,
			moderation: "low",
		});
	});

	it("moderation で断られたら refused、他のエラーは failed にする", async () => {
		const refused = fakeFetch([
			json({ error: { code: "moderation_blocked", message: "no" } }, 400),
		]);
		await expect(
			imageGenerator("openai", {
				apiKey: "k",
				model: "m",
				fetch: refused.fetch,
			}).generate({ prompt: "p", aspect: "square" }),
		).rejects.toMatchObject({ kind: "refused" });

		const failed = fakeFetch([json({ error: { message: "bad key" } }, 401)]);
		await expect(
			imageGenerator("openai", {
				apiKey: "k",
				model: "m",
				fetch: failed.fetch,
			}).generate({ prompt: "p", aspect: "square" }),
		).rejects.toMatchObject({ kind: "failed" });
	});
});

describe("gemini", () => {
	it("Interactions API に縦横比を渡し、出力の画像を返す", async () => {
		const { fetch, calls } = fakeFetch([
			json({
				steps: [
					{ type: "model_output", content: [{ type: "text", text: "here" }] },
					{
						type: "model_output",
						content: [
							{ type: "image", data: btoa("bg"), mime_type: "image/jpeg" },
						],
					},
				],
			}),
		]);
		const image = await imageGenerator("gemini", {
			apiKey: "g-1",
			model: "gemini-3.1-flash-image",
			fetch,
		}).generate({ prompt: "a castle", aspect: "landscape" });

		expect(decoded(image.data)).toBe("bg");
		expect(image.mimeType).toBe("image/jpeg");
		expect(calls[0].url).toBe(
			"https://generativelanguage.googleapis.com/v1beta/interactions",
		);
		expect(calls[0].headers["x-goog-api-key"]).toBe("g-1");
		expect(calls[0].body).toEqual({
			model: "gemini-3.1-flash-image",
			input: "a castle",
			response_format: { type: "image", aspect_ratio: "16:9" },
		});
	});

	it("画像が無い答えは refused にする", async () => {
		const { fetch } = fakeFetch([
			json({ steps: [{ content: [{ type: "text", text: "I can't" }] }] }),
		]);
		await expect(
			imageGenerator("gemini", { apiKey: "k", model: "m", fetch }).generate({
				prompt: "p",
				aspect: "square",
			}),
		).rejects.toMatchObject({ kind: "refused" });
	});
});

describe("fal", () => {
	it("モデルの URL に safety checker を切って頼み、返った URL から画像を取る", async () => {
		const { fetch, calls } = fakeFetch([
			json({
				images: [{ url: "https://v3.fal.media/files/a.png" }],
				has_nsfw_concepts: [false],
			}),
			png("item"),
		]);
		const image = await imageGenerator("fal", {
			apiKey: "f-1",
			model: "fal-ai/flux/dev",
			fetch,
		}).generate({ prompt: "a sword", aspect: "square" });

		expect(decoded(image.data)).toBe("item");
		expect(calls[0].url).toBe("https://fal.run/fal-ai/flux/dev");
		expect(calls[0].headers.authorization).toBe("Key f-1");
		expect(calls[0].body).toMatchObject({
			prompt: "a sword",
			image_size: { width: 1024, height: 1024 },
			num_images: 1,
			enable_safety_checker: false,
		});
		expect(calls[1].url).toBe("https://v3.fal.media/files/a.png");
	});

	it("checker に止められた画像は取りに行かず refused にする", async () => {
		const { fetch, calls } = fakeFetch([
			json({ images: [{ url: "https://x/a.png" }], has_nsfw_concepts: [true] }),
		]);
		await expect(
			imageGenerator("fal", { apiKey: "k", model: "m", fetch }).generate({
				prompt: "p",
				aspect: "square",
			}),
		).rejects.toMatchObject({ kind: "refused" });
		expect(calls).toHaveLength(1);
	});
});

describe("modelslab", () => {
	it("すぐできた画像はその URL から取る", async () => {
		const { fetch, calls } = fakeFetch([
			json({ status: "success", id: 1, output: ["https://ml/a.png"] }),
			png("chara"),
		]);
		const image = await imageGenerator("modelslab", {
			apiKey: "m-1",
			model: "anime-xl",
			fetch,
		}).generate({ prompt: "a girl", aspect: "portrait" });

		expect(decoded(image.data)).toBe("chara");
		expect(calls[0].url).toBe("https://modelslab.com/api/v6/images/text2img");
		expect(calls[0].body).toMatchObject({
			key: "m-1",
			model_id: "anime-xl",
			prompt: "a girl",
			width: 680,
			height: 1024,
			samples: 1,
			safety_checker: false,
		});
	});

	it("処理中なら eta だけ待って fetch で取り直す", async () => {
		const waits: number[] = [];
		const { fetch, calls } = fakeFetch([
			json({ status: "processing", id: 42, eta: 5 }),
			json({ status: "processing", id: 42, eta: 0 }),
			json({ status: "success", id: 42, output: ["https://ml/b.png"] }),
			png("late"),
		]);
		const image = await imageGenerator("modelslab", {
			apiKey: "m-1",
			model: "anime-xl",
			fetch,
			sleep: async (ms) => {
				waits.push(ms);
			},
		}).generate({ prompt: "p", aspect: "square" });

		expect(decoded(image.data)).toBe("late");
		expect(waits).toEqual([5000, 2000]);
		expect(calls[1].url).toBe("https://modelslab.com/api/v6/images/fetch");
		expect(calls[1].body).toEqual({ key: "m-1", request_id: 42 });
	});

	it("待ちきれなければ failed にする", async () => {
		const answers = Array.from({ length: 30 }, () =>
			json({ status: "processing", id: 7, eta: 60 }),
		);
		const { fetch } = fakeFetch(answers);
		await expect(
			imageGenerator("modelslab", {
				apiKey: "k",
				model: "m",
				fetch,
				sleep: async () => undefined,
			}).generate({ prompt: "p", aspect: "square" }),
		).rejects.toBeInstanceOf(ImageGenerationError);
	});

	it("error の答えは failed にする", async () => {
		const { fetch } = fakeFetch([
			json({ status: "error", messege: "invalid key" }),
		]);
		await expect(
			imageGenerator("modelslab", { apiKey: "k", model: "m", fetch }).generate({
				prompt: "p",
				aspect: "square",
			}),
		).rejects.toThrow("invalid key");
	});
});

describe("参照画像", () => {
	const reference = { data: new Uint8Array([1, 2]), mimeType: "image/png" };
	const uri = "data:image/png;base64,AQI=";
	const draw = (
		provider: "openai" | "gemini" | "fal" | "modelslab",
		model: string,
		answers: (() => Response)[],
		count = 1,
	) => {
		const { fetch, calls } = fakeFetch(answers);
		const generator = imageGenerator(provider, {
			apiKey: "k",
			model,
			fetch,
			sleep: async () => undefined,
		});
		return generator
			.generate({
				prompt: "p",
				aspect: null,
				references: Array.from({ length: count }, () => reference),
			})
			.then(() => calls);
	};
	const falAnswers = () => [
		json({ images: [{ url: "https://x/a.png" }] }),
		png("a"),
	];

	it("openai は edits に送り、形は元に任せる", async () => {
		const [call] = await draw("openai", "gpt-image-2", [
			json({ data: [{ b64_json: btoa("a") }] }),
		]);
		expect(call.url).toBe("https://api.openai.com/v1/images/edits");
		expect(call.body).toMatchObject({
			images: [{ image_url: uri }],
			size: "auto",
		});
	});

	it("gemini は入力に画像を並べ、形を指定しない", async () => {
		const [call] = await draw("gemini", "m", [
			json({ output_image: { data: btoa("a") } }),
		]);
		expect(call.body).toEqual({
			model: "m",
			input: [
				{ type: "text", text: "p" },
				{ type: "image", mime_type: "image/png", data: "AQI=" },
			],
			response_format: { type: "image" },
		});
	});

	it("fal はモデルごとの項目名で送り、知らないモデルには送らない", async () => {
		const [multi] = await draw("fal", "fal-ai/flux-2/edit", falAnswers(), 2);
		expect(multi.body).toMatchObject({ image_urls: [uri, uri] });
		const [single] = await draw("fal", "fal-ai/flux-pro/kontext", falAnswers());
		expect(single.body).toMatchObject({ image_url: uri });
		expect(
			imageGenerator("fal", { apiKey: "k", model: "fal-ai/flux/dev" })
				.references,
		).toBeUndefined();
	});

	it("fal の kontext は aspect_ratio で形を受ける", async () => {
		const { fetch, calls } = fakeFetch(falAnswers());
		await imageGenerator("fal", {
			apiKey: "k",
			model: "fal-ai/flux-pro/kontext",
			fetch,
		}).generate({ prompt: "p", aspect: "landscape", references: [reference] });
		expect(calls[0].body).toMatchObject({ aspect_ratio: "16:9" });
		expect(calls[0].body).not.toHaveProperty("image_size");
	});

	it("modelslab は画像を上げてから、その URL で描く", async () => {
		const uploaded = json({ status: "success", output: ["https://x/in.png"] });
		const done = json({ status: "success", output: ["https://x/out.png"] });
		const calls = await draw("modelslab", "sd", [uploaded, done, png("a")]);
		expect(calls[0].body).toMatchObject({ init_image: uri });
		expect(calls[1].url).toMatch(/\/images\/img2img$/);
		expect(calls[1].body).toMatchObject({ init_image: "https://x/in.png" });
		const qwen = await draw("modelslab", "qwen-edit-2511", [
			uploaded,
			json({ status: "processing", id: 5 }),
			done,
			png("a"),
		]);
		expect(qwen[1].body).toMatchObject({ init_image: ["https://x/in.png"] });
		expect(qwen[2].url).toBe(
			"https://modelslab.com/api/v6/image_editing/fetch/5",
		);
	});
});
