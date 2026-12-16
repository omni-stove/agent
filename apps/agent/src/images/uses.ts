/** The shape of a generated image: 1:1, taller than wide (about 2:3), or wider than tall (about 16:9). */
export type ImageAspect = "square" | "portrait" | "landscape";

/** The aspects `generate_image` takes, in the order its schema lists them. */
export const IMAGE_ASPECTS: readonly ImageAspect[] = [
	"square",
	"portrait",
	"landscape",
];

/**
 * The uses of `generate_image`: each is drawn by the model `IMAGE_MODELS` sets for it (`parseImageModels`), in `aspect`
 * when neither the call nor its template names a shape. What each is called in each locale is in `imageWords`.
 */
export const IMAGE_USES = {
	character: { aspect: "portrait" },
	background: { aspect: "landscape" },
	item: { aspect: "square" },
	general: { aspect: "square" },
} as const satisfies Record<string, { aspect: ImageAspect }>;

/** The name of a use in {@link IMAGE_USES}. */
export type ImageUse = keyof typeof IMAGE_USES;

/** Every use, in the order of {@link IMAGE_USES}. */
export const IMAGE_USE_NAMES = Object.keys(IMAGE_USES) as ImageUse[];

/** Whether `value` names a use in {@link IMAGE_USES}. */
export function isImageUse(value: string): value is ImageUse {
	return Object.hasOwn(IMAGE_USES, value);
}

/**
 * Returns the use of an image whose request and template name none: `general`, or else the first one set up.
 *
 * @param generators The generator of each use set up (`imageGeneratorsFrom`).
 * @returns `null` when none is set up.
 */
export function fallbackUse(
	generators: Partial<Record<ImageUse, unknown>>,
): ImageUse | null {
	return generators.general !== undefined
		? "general"
		: (IMAGE_USE_NAMES.find((use) => generators[use] !== undefined) ?? null);
}
