import {
	type DrawImageDeps,
	drawImage,
	type GeneratedImageBucket,
	orderLabel,
} from "../../images/draw";
import {
	ImageGenerationError,
	type ImageGenerator,
} from "../../images/generators";
import {
	findPurpose,
	hasPurposes,
	IMAGE_ASPECTS,
	IMAGE_PURPOSE_IDS,
	IMAGE_USE_NAMES,
	IMAGE_USES,
	type ImageAspect,
	type ImageUse,
} from "../../images/purposes";
import type { ImageRequestStore } from "../../images/store";
import type {
	ConversationTool,
	GeneratedImagesPost,
	ImageRequestPost,
} from "../../types";
import { ToolError } from "../errors";

/** The input of `generate_image`, as the model sends it. */
export interface GenerateImageInput {
	use: ImageUse;
	/** A purpose ID of `use`; any other value is treated as not given. */
	purpose?: string;
	/** What to draw, in English. */
	description: string;
	aspect?: ImageAspect;
}

/**
 * What `generate_image` returns: `drawn` with the image's post, or `awaiting_purpose` with the card on which the
 * requester picks the purpose. The model sees `status` and `use`; `posts` go to the thread.
 */
export type GenerateImageOutput =
	| { status: "drawn"; use: ImageUse; posts: [GeneratedImagesPost] }
	| { status: "awaiting_purpose"; use: ImageUse; posts: [ImageRequestPost] };

/** What {@link generateImageTool} works with. */
export interface GenerateImageDeps {
	/** The generator of each use set up (`imageGeneratorsFrom`); a use left out is answered as not set up. */
	generators: Partial<Record<ImageUse, ImageGenerator>>;
	/** Where the image is kept until the thread's post uploads it. */
	bucket: GeneratedImageBucket;
	/** The thread's image requests, where a request without its purpose waits for the requester's pick. */
	requests: Pick<ImageRequestStore, "create">;
	/** Defaults to `crypto.randomUUID`. */
	newId?: () => string;
}

/**
 * Builds the conversation tool `generate_image`, which draws one image of a use of `IMAGE_USES` with the model the
 * deployment set for that use, and posts it to the thread.
 *
 * When the call names a purpose of the use, or the use has none, the image is drawn at once ({@link drawImage}).
 * Otherwise the request is recorded in the thread and its card asks the requester for the purpose; the thread
 * draws it once they pick one.
 *
 * @throws ToolError (from `run`) when the use has no model set up, or the service refuses or fails.
 */
export function generateImageTool(
	deps: GenerateImageDeps,
): ConversationTool<GenerateImageInput, GenerateImageOutput> {
	return {
		name: "generate_image",
		description:
			"Draw one image, which is posted to the thread after your reply. Without a purpose of the use, the requester picks it on a card first.",
		inputSchema: {
			type: "object",
			properties: {
				use: { type: "string", enum: IMAGE_USE_NAMES },
				purpose: {
					type: "string",
					enum: IMAGE_PURPOSE_IDS,
					description: "The purpose the thread names.",
				},
				description: {
					type: "string",
					description:
						"What to draw, in English, with every detail the thread gives.",
				},
				aspect: {
					type: "string",
					enum: IMAGE_ASPECTS,
					description: "The shape the user asked for.",
				},
			},
			required: ["use", "description"],
			additionalProperties: false,
		},
		async run(input, context) {
			const generator = deps.generators[input.use];
			if (generator === undefined) {
				throw new ToolError(
					`${IMAGE_USES[input.use].label}の画像を描くモデルが設定されていません。管理者に IMAGE_MODELS の設定を頼んでください`,
				);
			}
			const purpose =
				findPurpose(input.use, input.purpose ?? null) === null
					? null
					: (input.purpose ?? null);
			const aspect = input.aspect ?? null;
			if (purpose === null && hasPurposes(input.use)) {
				const request = deps.requests.create({
					use: input.use,
					description: input.description,
					aspect,
					requestedBy: context.user,
				});
				return {
					status: "awaiting_purpose",
					use: input.use,
					posts: [{ kind: "image_request", request }],
				};
			}
			const order = {
				use: input.use,
				purpose,
				description: input.description,
				aspect,
			};
			const drawDeps: DrawImageDeps = {
				generator,
				bucket: deps.bucket,
				...(deps.newId === undefined ? {} : { newId: deps.newId }),
			};
			try {
				return {
					status: "drawn",
					use: input.use,
					posts: [await drawImage(drawDeps, order)],
				};
			} catch (error) {
				if (!(error instanceof ImageGenerationError)) {
					throw error;
				}
				console.error("generate_image", error);
				throw new ToolError(imageFailureMessage(error, orderLabel(order)));
			}
		},
	};
}

/** What the thread is told when drawing an image labelled `label` failed with `error`. */
export function imageFailureMessage(
	error: ImageGenerationError,
	label: string,
): string {
	return error.kind === "refused"
		? `${label}の生成を画像生成サービスに断られました。内容を変えて頼んでください`
		: `${label}を生成できませんでした。しばらくしてからやり直してください`;
}
