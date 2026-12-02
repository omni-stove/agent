import type { GeneratedImagesPost } from "../types";
import type { ImageGenerator } from "./generators";
import {
	findPurpose,
	IMAGE_USES,
	type ImageAspect,
	type ImageUse,
} from "./purposes";

/** The part of the `SNAPSHOTS` R2 bucket that {@link drawImage} writes to. R2's bucket satisfies it. */
export interface GeneratedImageBucket {
	put(
		key: string,
		value: Uint8Array,
		options: { httpMetadata: { contentType: string } },
	): Promise<unknown>;
}

/** What {@link drawImage} works with. */
export interface DrawImageDeps {
	generator: ImageGenerator;
	/** Where the image is kept until the thread's post uploads it. */
	bucket: GeneratedImageBucket;
	/** Defaults to `crypto.randomUUID`. */
	newId?: () => string;
}

/** What to draw: the use, its purpose (`null` for a use without purposes), the description, and the shape asked for. */
export interface ImageOrder {
	use: ImageUse;
	purpose: string | null;
	description: string;
	aspect: ImageAspect | null;
}

/** The prefix of the keys in the `SNAPSHOTS` bucket that {@link drawImage} stores images under. */
export const GENERATED_IMAGE_PREFIX = "generated-images/";

const EXTENSIONS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
};

/**
 * Returns the label of `order` as the thread shows it: the purpose's label, or the use's when it has none.
 */
export function orderLabel(order: Pick<ImageOrder, "use" | "purpose">): string {
	return (
		findPurpose(order.use, order.purpose)?.label ?? IMAGE_USES[order.use].label
	);
}

/**
 * Draws `order` with `deps.generator`: the purpose's framing goes before the description, and the shape is the
 * one asked for, else the purpose's, else the use's. The image is stored in the bucket under
 * {@link GENERATED_IMAGE_PREFIX}.
 *
 * Used by `generate_image` when the thread says the purpose, and by the thread when the requester picks it.
 *
 * @returns The post that uploads the image to the thread, captioned with {@link orderLabel}.
 * @throws {ImageGenerationError} When the service refuses or fails.
 */
export async function drawImage(
	deps: DrawImageDeps,
	order: ImageOrder,
): Promise<GeneratedImagesPost> {
	const purpose = findPurpose(order.use, order.purpose);
	const image = await deps.generator.generate({
		prompt:
			purpose === null
				? order.description
				: `${purpose.framing}\n\n${order.description}`,
		aspect: order.aspect ?? purpose?.aspect ?? IMAGE_USES[order.use].aspect,
	});
	const extension = EXTENSIONS[image.mimeType] ?? "png";
	const id = (deps.newId ?? (() => crypto.randomUUID()))();
	const key = `${GENERATED_IMAGE_PREFIX}${id}.${extension}`;
	await deps.bucket.put(key, image.data, {
		httpMetadata: { contentType: image.mimeType },
	});
	return {
		kind: "images",
		text: orderLabel(order),
		images: [
			{
				key,
				filename: `${order.purpose ?? order.use}-${id.slice(0, 8)}.${extension}`,
			},
		],
	};
}
