import type { ImageAspect } from "./purposes";

/** An image as a generator returns it. */
export interface GeneratedImage {
	data: Uint8Array;
	/** `image/png`, `image/jpeg` or `image/webp`. */
	mimeType: string;
}

/** What is asked of a generator: the whole prompt, and the shape of the image. */
export interface ImageRequest {
	prompt: string;
	aspect: ImageAspect;
}

/** Makes one image from a prompt with one model of one service. */
export interface ImageGenerator {
	/**
	 * @throws {ImageGenerationError} When the service refuses the prompt, fails, or answers with no image.
	 */
	generate(request: ImageRequest): Promise<GeneratedImage>;
}

/**
 * Why an image could not be made: `refused` when the service turned the prompt down by its policy, `failed` for
 * anything else (the service down, a wrong key or model, a timeout).
 */
export class ImageGenerationError extends Error {
	override readonly name = "ImageGenerationError";
	readonly kind: "refused" | "failed";

	constructor(kind: "refused" | "failed", message: string) {
		super(message);
		this.kind = kind;
	}
}

/** The services `IMAGE_MODELS` can name. */
export type ImageProvider = "openai" | "gemini" | "fal" | "modelslab";

/** Every {@link ImageProvider}, in the order the docs list them. */
export const IMAGE_PROVIDERS: readonly ImageProvider[] = [
	"openai",
	"gemini",
	"fal",
	"modelslab",
];

/** The env var holding each provider's API key. */
export const IMAGE_PROVIDER_KEYS = {
	openai: "OPENAI_API_KEY",
	gemini: "GEMINI_API_KEY",
	fal: "FAL_KEY",
	modelslab: "MODELSLAB_API_KEY",
} as const satisfies Record<ImageProvider, string>;

/** What every generator takes: its API key and model, and `fetch` and `sleep`, which tests replace. */
export interface GeneratorOptions {
	apiKey: string;
	model: string;
	fetch?: typeof fetch;
	sleep?: (ms: number) => Promise<void>;
}

/**
 * Builds the generator of `provider`.
 *
 * @param provider The service, as `IMAGE_MODELS` names it.
 * @param options The service's API key and model ID, as the service names the model.
 */
export function imageGenerator(
	provider: ImageProvider,
	options: GeneratorOptions,
): ImageGenerator {
	switch (provider) {
		case "openai":
			return new OpenAiImages(options);
		case "gemini":
			return new GeminiImages(options);
		case "fal":
			return new FalImages(options);
		case "modelslab":
			return new ModelsLabImages(options);
	}
}

// Only these three sizes are accepted by every GPT image model; the newer ones take any size too.
const OPENAI_SIZES: Record<ImageAspect, string> = {
	square: "1024x1024",
	portrait: "1024x1536",
	landscape: "1536x1024",
};

/** OpenAI's Images API (`POST /v1/images/generations`), for GPT image models. */
class OpenAiImages implements ImageGenerator {
	readonly #options: GeneratorOptions;

	constructor(options: GeneratorOptions) {
		this.#options = options;
	}

	async generate(request: ImageRequest): Promise<GeneratedImage> {
		const response = await send(
			this.#options,
			"https://api.openai.com/v1/images/generations",
			{ authorization: `Bearer ${this.#options.apiKey}` },
			{
				model: this.#options.model,
				prompt: request.prompt,
				size: OPENAI_SIZES[request.aspect],
				n: 1,
				// The deployment chooses who may use the agent, so the stricter default filter is not wanted.
				moderation: "low",
				output_format: "png",
			},
		);
		const body = (await response.json()) as {
			data?: { b64_json?: string }[];
			error?: { code?: string; message?: string };
		};
		if (!response.ok) {
			throw new ImageGenerationError(
				body.error?.code === "moderation_blocked" ? "refused" : "failed",
				`OpenAI answered ${response.status}: ${body.error?.message ?? ""}`,
			);
		}
		const data = body.data?.[0]?.b64_json;
		if (data === undefined) {
			throw new ImageGenerationError("failed", "OpenAI returned no image");
		}
		return { data: fromBase64(data), mimeType: "image/png" };
	}
}

const GEMINI_ASPECTS: Record<ImageAspect, string> = {
	square: "1:1",
	portrait: "2:3",
	landscape: "16:9",
};

// The Interactions API fixes its request and response shapes by this header; a newer revision may change them.
const GEMINI_API_REVISION = "2026-05-20";

/** Google's Gemini image models, through the Gemini API's Interactions API. */
class GeminiImages implements ImageGenerator {
	readonly #options: GeneratorOptions;

	constructor(options: GeneratorOptions) {
		this.#options = options;
	}

	async generate(request: ImageRequest): Promise<GeneratedImage> {
		const response = await send(
			this.#options,
			"https://generativelanguage.googleapis.com/v1beta/interactions",
			{
				"x-goog-api-key": this.#options.apiKey,
				"api-revision": GEMINI_API_REVISION,
			},
			{
				model: this.#options.model,
				input: request.prompt,
				response_format: {
					type: "image",
					aspect_ratio: GEMINI_ASPECTS[request.aspect],
				},
			},
		);
		const body = (await response.json()) as {
			output_image?: GeminiImage;
			steps?: { type?: string; content?: GeminiImage[] }[];
			error?: { message?: string; status?: string };
		};
		if (!response.ok) {
			throw new ImageGenerationError(
				"failed",
				`Gemini answered ${response.status}: ${body.error?.message ?? ""}`,
			);
		}
		const image =
			body.output_image ??
			body.steps
				?.flatMap((step) => step.content ?? [])
				.find((block) => block.type === "image");
		if (image?.data === undefined) {
			// Gemini answers a prompt it will not draw with text alone rather than an error.
			throw new ImageGenerationError("refused", "Gemini returned no image");
		}
		return {
			data: fromBase64(image.data),
			mimeType: image.mime_type ?? "image/png",
		};
	}
}

interface GeminiImage {
	type?: string;
	data?: string;
	mime_type?: string;
}

const PIXELS: Record<ImageAspect, { width: number; height: number }> = {
	square: { width: 1024, height: 1024 },
	portrait: { width: 832, height: 1248 },
	landscape: { width: 1344, height: 768 },
};

/** fal.ai's synchronous endpoint (`https://fal.run/<model>`), for its text-to-image models such as FLUX. */
class FalImages implements ImageGenerator {
	readonly #options: GeneratorOptions;

	constructor(options: GeneratorOptions) {
		this.#options = options;
	}

	async generate(request: ImageRequest): Promise<GeneratedImage> {
		const response = await send(
			this.#options,
			`https://fal.run/${this.#options.model}`,
			{ authorization: `Key ${this.#options.apiKey}` },
			{
				prompt: request.prompt,
				image_size: PIXELS[request.aspect],
				num_images: 1,
				// The deployment chooses who may use the agent; fal still checks unless the account may turn it off.
				enable_safety_checker: false,
				output_format: "png",
			},
		);
		const body = (await response.json()) as {
			images?: { url?: string; content_type?: string }[];
			has_nsfw_concepts?: boolean[];
			detail?: unknown;
		};
		if (!response.ok) {
			throw new ImageGenerationError(
				"failed",
				`fal answered ${response.status}: ${JSON.stringify(body.detail ?? "")}`,
			);
		}
		const url = body.images?.[0]?.url;
		if (url === undefined) {
			throw new ImageGenerationError("failed", "fal returned no image");
		}
		if (body.has_nsfw_concepts?.[0] === true) {
			// fal blacks the image out when the account may not turn the checker off.
			throw new ImageGenerationError(
				"refused",
				"fal's safety checker blocked the image",
			);
		}
		return download(this.#options, url);
	}
}

// ModelsLab takes at most 1024 on a side, in multiples of 8.
const MODELSLAB_PIXELS: Record<ImageAspect, { width: number; height: number }> =
	{
		square: { width: 1024, height: 1024 },
		portrait: { width: 680, height: 1024 },
		landscape: { width: 1024, height: 584 },
	};

// A Worker request may wait on I/O for long, but a thread should not wait on a queue forever.
const MODELSLAB_MAX_WAIT_MS = 180_000;
const MODELSLAB_MIN_POLL_MS = 2_000;
const MODELSLAB_MAX_POLL_MS = 15_000;

/** ModelsLab's text-to-image API (`/api/v6/images/text2img`), polling `/api/v6/images/fetch` while it is queued. */
class ModelsLabImages implements ImageGenerator {
	readonly #options: GeneratorOptions;

	constructor(options: GeneratorOptions) {
		this.#options = options;
	}

	async generate(request: ImageRequest): Promise<GeneratedImage> {
		const sleep = this.#options.sleep ?? defaultSleep;
		let body = await this.#call(
			"https://modelslab.com/api/v6/images/text2img",
			{
				key: this.#options.apiKey,
				model_id: this.#options.model,
				prompt: request.prompt,
				...MODELSLAB_PIXELS[request.aspect],
				samples: 1,
				// The deployment chooses who may use the agent; ModelsLab otherwise replaces a flagged image with a blank.
				safety_checker: false,
			},
		);
		let waited = 0;
		while (body.status === "processing") {
			if (body.id === undefined || waited >= MODELSLAB_MAX_WAIT_MS) {
				throw new ImageGenerationError(
					"failed",
					`ModelsLab did not finish the image (id ${body.id ?? "none"})`,
				);
			}
			const wait = Math.min(
				MODELSLAB_MAX_POLL_MS,
				Math.max(MODELSLAB_MIN_POLL_MS, (body.eta ?? 0) * 1000),
			);
			await sleep(wait);
			waited += wait;
			body = await this.#call("https://modelslab.com/api/v6/images/fetch", {
				key: this.#options.apiKey,
				request_id: body.id,
			});
		}
		const url = body.output?.[0];
		if (body.status !== "success" || url === undefined) {
			throw new ImageGenerationError(
				"failed",
				`ModelsLab answered ${body.status ?? "nothing"}: ${body.message ?? body.messege ?? ""}`,
			);
		}
		return download(this.#options, url);
	}

	async #call(url: string, payload: object): Promise<ModelsLabResponse> {
		const response = await send(this.#options, url, {}, payload);
		if (!response.ok) {
			throw new ImageGenerationError(
				"failed",
				`ModelsLab answered ${response.status}: ${await response.text()}`,
			);
		}
		return (await response.json()) as ModelsLabResponse;
	}
}

interface ModelsLabResponse {
	status?: "success" | "processing" | "error";
	id?: number;
	eta?: number;
	output?: string[];
	message?: string;
	// Some of ModelsLab's endpoints spell the error field this way.
	messege?: string;
}

/** POSTs `payload` as JSON to `url`, turning a network failure into an {@link ImageGenerationError}. */
async function send(
	options: GeneratorOptions,
	url: string,
	headers: Record<string, string>,
	payload: object,
): Promise<Response> {
	try {
		return await (options.fetch ?? fetch)(url, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(payload),
		});
	} catch (error) {
		throw new ImageGenerationError(
			"failed",
			`could not reach ${url}: ${error}`,
		);
	}
}

/** Downloads the image a service left at `url`. */
async function download(
	options: GeneratorOptions,
	url: string,
): Promise<GeneratedImage> {
	let response: Response;
	try {
		response = await (options.fetch ?? fetch)(url);
	} catch (error) {
		throw new ImageGenerationError(
			"failed",
			`could not download ${url}: ${error}`,
		);
	}
	if (!response.ok) {
		throw new ImageGenerationError(
			"failed",
			`downloading ${url} answered ${response.status}`,
		);
	}
	const type = response.headers.get("content-type")?.split(";")[0]?.trim();
	return {
		data: new Uint8Array(await response.arrayBuffer()),
		mimeType: type?.startsWith("image/") ? type : "image/png",
	};
}

function fromBase64(data: string): Uint8Array {
	return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
