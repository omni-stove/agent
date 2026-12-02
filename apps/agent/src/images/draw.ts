import type { Locale } from "../i18n/locale";
import type { GeneratedImagesPost } from "../types";
import { ImageGenerationError, type ImageGenerator } from "./generators";
import { imageWords } from "./messages";
import {
	findPurpose,
	IMAGE_USES,
	type ImageAspect,
	type ImagePurpose,
	type ImageUse,
} from "./purposes";

/** What {@link drawImage} works with. */
export interface DrawImageDeps {
	generator: ImageGenerator;
	/** Returns the description in English (`translateDescription`). */
	toEnglish: (description: string) => Promise<string>;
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

/** The largest image, in bytes, that {@link drawImage} returns. */
// The post crosses the thread Agent's RPC boundary, whose messages are limited to 32 MiB, with the turn's other posts.
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const EXTENSIONS: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/webp": "webp",
};

/**
 * Returns the label of `order` as the thread shows it, in the thread's `locale`: the purpose's label, the use's
 * when it has none, or the word for an image (「画像」) without a use.
 */
export function orderLabel(
	order: {
		use: ImageUse | null;
		purpose: string | null;
	},
	locale: Locale,
): string {
	const words = imageWords(locale);
	if (order.use === null) {
		return words.image;
	}
	return order.purpose === null ||
		findPurpose(order.use, order.purpose) === null
		? words.uses[order.use]
		: words.purposes[order.purpose as ImagePurpose];
}

/**
 * Draws `order` with `deps.generator`: the purpose's framing goes before the description in English, and the shape is the
 * one asked for, else the purpose's, else the use's.
 *
 * Used by `generate_image` when the thread says all it needs, and by the thread when the requester filled in the rest.
 *
 * @param locale The thread's language, which the caption is in.
 * @returns The post that uploads the image to the thread, captioned with {@link orderLabel}.
 * @throws {ImageGenerationError} When the service refuses or fails, the description cannot be translated, or the
 *   image is over {@link MAX_IMAGE_BYTES}.
 */
export async function drawImage(
	deps: DrawImageDeps,
	order: ImageOrder,
	locale: Locale,
): Promise<GeneratedImagesPost> {
	const purpose = findPurpose(order.use, order.purpose);
	const description = await deps.toEnglish(order.description);
	const image = await deps.generator.generate({
		prompt:
			purpose === null ? description : `${purpose.framing}\n\n${description}`,
		aspect: order.aspect ?? purpose?.aspect ?? IMAGE_USES[order.use].aspect,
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
		kind: "images",
		text: orderLabel(order, locale),
		images: [
			{
				data: image.data,
				filename: `${order.purpose ?? order.use}-${id.slice(0, 8)}.${extension}`,
				mimeType: image.mimeType,
			},
		],
	};
}
