import type { Locale } from "../i18n/locale";
import type { GeneratedImagesPost } from "../types";
import { ImageGenerationError, type ImageGenerator } from "./generators";
import { imageWords } from "./messages";
import type { ImagePromptSource } from "./prompt";
import {
	checkReferences,
	type ImageReference,
	isEdit,
	MAX_REFERENCE_BYTES,
	type ReferenceImage,
	referencePrompt,
} from "./references";

import { IMAGE_USES, type ImageAspect, type ImageUse } from "./uses";

/** What {@link drawImage} works with. */
export interface DrawImageDeps {
	generator: ImageGenerator;
	/** Writes the English description to draw (`writeImagePrompt`). */
	writePrompt: (source: ImagePromptSource) => Promise<string>;
	/**
	 * Downloads image `id` of the thread.
	 *
	 * @throws {ImageReferenceError} When it cannot be read or is over `maxBytes`.
	 */
	loadReference: (id: number, maxBytes: number) => Promise<ReferenceImage>;
	/** Defaults to `crypto.randomUUID`. */
	newId?: () => string;
}

/** What to draw: the use, the description, the template, the shape asked for, and the reference images. */
export interface ImageOrder {
	use: ImageUse;
	description: string;
	/** The text of the image template to work the description into; `null` for none. */
	template: string | null;
	/** The prompt the requester kept in the form, drawn as it is; `null` to write one. */
	prompt: string | null;
	aspect: ImageAspect | null;
	references: readonly ImageReference[];
}

/** The largest image, in bytes, that {@link drawImage} returns. */
// The post crosses the thread Agent's RPC boundary, whose messages are limited to 32 MiB, with the turn's other posts.
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const EXTENSIONS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
};

/**
 * Returns the label of `order` as the thread shows it, in the thread's `locale`: its use, or the word for an image
 * (「画像」) without one.
 */
export function orderLabel(
	order: { use: ImageUse | null },
	locale: Locale,
): string {
	const words = imageWords(locale);
	return order.use === null ? words.image : words.uses[order.use];
}

/**
 * Draws `order` with `deps.generator`: the prompt kept in the form, or else the one `deps.writePrompt` writes, and the shape is the one
 * asked for, else the use's. An edit of an image keeps the image's shape unless one is asked for.
 *
 * Used by `generate_image` when the thread says all it needs, and by the thread when the requester filled in the rest.
 *
 * @param locale The thread's language, which the caption is in.
 * @returns The post that uploads the image to the thread, with no text: the image says what it is; and the prompt it
 *   was drawn from, without the words about the references, for drawing it again.
 * @throws {ImageReferenceError} When the model cannot use the references, or one cannot be read.
 * @throws {ImageGenerationError} When the service refuses or fails, the prompt cannot be written, or the
 *   image is over {@link MAX_IMAGE_BYTES}.
 */
export async function drawImage(
	deps: DrawImageDeps,
	order: ImageOrder,
	locale: Locale,
): Promise<{ post: GeneratedImagesPost; prompt: string }> {
	const edit = isEdit(order.references);
	const { references } = order;
	const label = orderLabel(order, locale);
	checkReferences(deps.generator, references, label, locale);
	const images: ReferenceImage[] = [];
	let left = MAX_REFERENCE_BYTES;
	for (const { image } of references) {
		const loaded = await deps.loadReference(image, left);
		left -= loaded.data.byteLength;
		images.push(loaded);
	}
	const prompt = order.prompt ?? (await deps.writePrompt(order));
	const image = await deps.generator.generate({
		prompt: [
			...(references.length === 0 ? [] : [referencePrompt(references)]),
			prompt,
		].join("\n\n"),
		aspect: order.aspect ?? (edit ? null : IMAGE_USES[order.use].aspect),
		...(images.length === 0 ? {} : { references: images }),
	});
	if (image.data.byteLength > MAX_IMAGE_BYTES) {
		throw new ImageGenerationError(
			"failed",
			`the image is ${image.data.byteLength} bytes, over ${MAX_IMAGE_BYTES}`,
		);
	}
	const extension = EXTENSIONS[image.mimeType] ?? "png";
	const id = (deps.newId ?? (() => crypto.randomUUID()))();
	return {
		post: {
			kind: "images",
			use: order.use,
			caption: order.description,
			images: [
				{
					data: image.data,
					filename: `${order.use}-${id.slice(0, 8)}.${extension}`,
					mimeType: image.mimeType,
				},
			],
		},
		prompt,
	};
}
