import type { ImageAspect } from "./purposes";
import type { ReferenceImage, ReferenceRole } from "./references";

/** An image as a generator returns it. */
export interface GeneratedImage {
	data: Uint8Array;
	/** `image/png`, `image/jpeg` or `image/webp`. */
	mimeType: string;
}

/** What is asked of a generator: the whole prompt, the shape of the image, and the reference images. */
export interface ImageRequest {
	prompt: string;
	/** `null` follows the references' own shape, and is given only with them. */
	aspect: ImageAspect | null;
	/** In the order the prompt numbers them. Only for a generator with {@link ImageGenerator.references}. */
	references?: readonly ReferenceImage[];
}

/** Which reference images a generator's model takes: how many, and for which roles (every role when left out). */
export interface ReferenceSupport {
	max: number;
	roles?: readonly ReferenceRole[];
}

/** Makes one image from a prompt, and reference images where its model takes them, with one model of one service. */
export interface ImageGenerator {
	/** Absent when the model takes no reference images (see `checkReferences`). */
	readonly references?: ReferenceSupport;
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

/** OpenAI's Images API (`POST /v1/images/generations`, or `/edits` with references), for GPT image models. */
class OpenAiImages implements ImageGenerator {
	readonly references = { max: 16 };
	readonly #options: GeneratorOptions;

	constructor(options: GeneratorOptions) {
		this.#options = options;
	}

	async generate(request: ImageRequest): Promise<GeneratedImage> {
		const references = request.references ?? [];
		const response = await send(
			this.#options,
			`https://api.openai.com/v1/images/${references.length === 0 ? "generations" : "edits"}`,
			{ authorization: `Bearer ${this.#options.apiKey}` },
			{
				model: this.#options.model,
				prompt: request.prompt,
				...(references.length === 0
					? {}
					: {
							images: references.map((image) => ({
								image_url: dataUri(image),
							})),
						}),
				size: request.aspect === null ? "auto" : OPENAI_SIZES[request.aspect],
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

const ASPECT_RATIOS: Record<ImageAspect, string> = {
	square: "1:1",
	portrait: "2:3",
	landscape: "16:9",
};

// The Interactions API fixes its request and response shapes by this header; a newer revision may change them.
const GEMINI_API_REVISION = "2026-05-20";

/** Google's Gemini image models, through the Gemini API's Interactions API. */
class GeminiImages implements ImageGenerator {
	readonly references = { max: 14 };
	readonly #options: GeneratorOptions;

	constructor(options: GeneratorOptions) {
		this.#options = options;
	}

	async generate(request: ImageRequest): Promise<GeneratedImage> {
		const references = request.references ?? [];
		const response = await send(
			this.#options,
			"https://generativelanguage.googleapis.com/v1beta/interactions",
			{
				"x-goog-api-key": this.#options.apiKey,
				"api-revision": GEMINI_API_REVISION,
			},
			{
				model: this.#options.model,
				input:
					references.length === 0
						? request.prompt
						: [
								{ type: "text", text: request.prompt },
								...references.map(({ data, mimeType }) => ({
									type: "image",
									mime_type: mimeType,
									data: toBase64(data),
								})),
							],
				response_format: {
					type: "image",
					// Gemini follows the input image's shape when none is named.
					...(request.aspect === null
						? {}
						: { aspect_ratio: ASPECT_RATIOS[request.aspect] }),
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

// fal names the input of each model on its own, with no rule in the model IDs for these.
const FAL_SINGLE_IMAGE_MODELS: readonly string[] = [
	"fal-ai/flux-pro/kontext",
	"fal-ai/flux-kontext/dev",
	"fal-ai/flux/dev/image-to-image",
	"fal-ai/qwen-image-edit",
];
const FAL_ASPECT_RATIO_MODEL =
	/\/(?:kontext|kontext\/multi|nano-banana[^/]*\/edit)$/;
const FAL_UNSIZED_MODELS: readonly string[] = [
	"fal-ai/flux-kontext/dev",
	"fal-ai/flux/dev/image-to-image",
];
// An image-to-image model repaints the image it is given rather than reading what is in it.
const REPAINT_ROLES: readonly ReferenceRole[] = ["edit", "composition"];

/** fal.ai's synchronous endpoint (`https://fal.run/<model>`), for its text-to-image and image editing models. */
class FalImages implements ImageGenerator {
	readonly references?: ReferenceSupport;
	readonly #options: GeneratorOptions;

	constructor(options: GeneratorOptions) {
		this.#options = options;
		const { model } = options;
		// A model that ignores the references would draw something else without an error, so only those known to
		// read them are given any.
		if (FAL_SINGLE_IMAGE_MODELS.includes(model)) {
			this.references = model.endsWith("/image-to-image")
				? { max: 1, roles: REPAINT_ROLES }
				: { max: 1 };
		} else if (/\/(?:edit|multi)$/.test(model)) {
			this.references = { max: 4 };
		}
	}

	#size(aspect: ImageAspect | null): object {
		const { model } = this.#options;
		if (aspect === null || FAL_UNSIZED_MODELS.includes(model)) {
			return {};
		}
		if (FAL_ASPECT_RATIO_MODEL.test(model)) {
			return { aspect_ratio: ASPECT_RATIOS[aspect] };
		}
		return {
			image_size: /\/gpt-image-1[^/]*\/edit$/.test(model)
				? OPENAI_SIZES[aspect]
				: PIXELS[aspect],
		};
	}

	#images(references: readonly ReferenceImage[]): object {
		const [first] = references;
		if (first === undefined) {
			return {};
		}
		return FAL_SINGLE_IMAGE_MODELS.includes(this.#options.model)
			? { image_url: dataUri(first) }
			: { image_urls: references.map(dataUri) };
	}

	async generate(request: ImageRequest): Promise<GeneratedImage> {
		const response = await send(
			this.#options,
			`https://fal.run/${this.#options.model}`,
			{ authorization: `Key ${this.#options.apiKey}` },
			{
				prompt: request.prompt,
				...this.#size(request.aspect),
				...this.#images(request.references ?? []),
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

/** The `strength` sent to `img2img`: how far the image may leave its source, from 0 to 1. */
const MODELSLAB_STRENGTH = 0.7;

/**
 * ModelsLab's text-to-image API (`/api/v6/images/text2img`), or with references `img2img` or `qwen_edit`, polling
 * the API's `fetch` while the image is queued. References are uploaded first, as these take URLs.
 */
class ModelsLabImages implements ImageGenerator {
	readonly references: ReferenceSupport;
	readonly #options: GeneratorOptions;

	constructor(options: GeneratorOptions) {
		this.#options = options;
		this.references = isQwenEdit(options.model)
			? { max: 4 }
			: options.model === "flux-kontext-dev"
				? { max: 2 }
				: { max: 1, roles: REPAINT_ROLES };
	}

	async generate(request: ImageRequest): Promise<GeneratedImage> {
		const urls: string[] = [];
		for (const reference of request.references ?? []) {
			urls.push(await this.#upload(reference));
		}
		const qwen = urls.length > 0 && isQwenEdit(this.#options.model);
		const api = `https://modelslab.com/api/v6/${qwen ? "image_editing" : "images"}`;
		const endpoint =
			urls.length === 0 ? "text2img" : qwen ? "qwen_edit" : "img2img";
		const body = await this.#finish(
			await this.#call(`${api}/${endpoint}`, {
				key: this.#options.apiKey,
				model_id: this.#options.model,
				prompt: request.prompt,
				...(request.aspect === null ? {} : MODELSLAB_PIXELS[request.aspect]),
				...(qwen
					? { init_image: urls }
					: urls.length === 0
						? {}
						: {
								init_image: urls[0],
								...(urls[1] === undefined ? {} : { init_image_2: urls[1] }),
								strength: MODELSLAB_STRENGTH,
							}),
				samples: 1,
				// The deployment chooses who may use the agent; ModelsLab otherwise replaces a flagged image with a blank.
				safety_checker: false,
			}),
			`${api}/fetch`,
		);
		return download(this.#options, outputUrl(body));
	}

	async #upload(reference: ReferenceImage): Promise<string> {
		const api = "https://modelslab.com/api/v6/image_editing";
		return outputUrl(
			await this.#finish(
				await this.#call(`${api}/base64_to_url`, {
					key: this.#options.apiKey,
					init_image: dataUri(reference),
				}),
				`${api}/fetch`,
			),
		);
	}

	/** Polls `fetchUrl` until `first` is no longer processing. */
	async #finish(
		first: ModelsLabResponse,
		fetchUrl: string,
	): Promise<ModelsLabResponse> {
		const sleep = this.#options.sleep ?? defaultSleep;
		let body = first;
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
			body = await this.#call(
				fetchUrl.endsWith("/image_editing/fetch")
					? `${fetchUrl}/${body.id}`
					: fetchUrl,
				{ key: this.#options.apiKey, request_id: body.id },
			);
		}
		return body;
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

function isQwenEdit(model: string): boolean {
	return model.startsWith("qwen-edit");
}

/** Returns the URL of the image of a finished ModelsLab response. */
function outputUrl(body: ModelsLabResponse): string {
	const url = body.output?.[0];
	if (body.status !== "success" || url === undefined) {
		throw new ImageGenerationError(
			"failed",
			`ModelsLab answered ${body.status ?? "nothing"}: ${body.message ?? body.messege ?? ""}`,
		);
	}
	return url;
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

function toBase64(data: Uint8Array): string {
	return Buffer.from(data).toString("base64");
}

function dataUri({ data, mimeType }: ReferenceImage): string {
	return `data:${mimeType};base64,${toBase64(data)}`;
}

function fromBase64(data: string): Uint8Array {
	return Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
