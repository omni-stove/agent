import type { Locale } from "../i18n/locale";
import { imageWords } from "./messages";

/** The shape of a generated image: 1:1, taller than wide (about 2:3), or wider than tall (about 16:9). */
export type ImageAspect = "square" | "portrait" | "landscape";

/** The aspects `generate_image` takes, in the order its schema lists them. */
export const IMAGE_ASPECTS: readonly ImageAspect[] = [
	"square",
	"portrait",
	"landscape",
];

/**
 * One purpose within a use: how every image made for it is composed. What it is called in each locale is in
 * `imageWords`, keyed by its ID.
 */
export interface ImagePurposeSpec {
	/** The framing prepended to the description, in English, so that every image of the purpose is composed alike. */
	framing: string;
	/** The aspect used when the call names none. */
	aspect: ImageAspect;
}

/**
 * One use: its purposes, which the requester picks from when the thread does not say. What it is called in each
 * locale is in `imageWords`, keyed by its name.
 */
export interface ImageUseSpec {
	/** Keyed by purpose ID, unique across every use. Empty for a use that is drawn as described, with no framing. */
	purposes: Record<string, ImagePurposeSpec>;
	/** The aspect of a use without purposes when the call names none. */
	aspect: ImageAspect;
}

/**
 * The uses of `generate_image` and their purposes. Each use is drawn by the model `IMAGE_MODELS` sets for it
 * (`parseImageModels`); a purpose fixes the framing and shape within it.
 */
export const IMAGE_USES = {
	character: {
		aspect: "portrait",
		purposes: {
			standing: {
				framing:
					"Character standing art. A single character, full body from head to toe, standing, on a plain solid background.",
				aspect: "portrait",
			},
			turnaround: {
				framing:
					"Character turnaround sheet. The same character shown full body from the front, the side and the back, side by side at the same scale, on a plain white background.",
				aspect: "landscape",
			},
			expressions: {
				framing:
					"Character expression sheet. The same character's head and shoulders in a grid, each with a different facial expression, on a plain background.",
				aspect: "square",
			},
			icon: {
				framing:
					"Character icon. A single character's head and shoulders, facing the viewer, centered, on a plain background.",
				aspect: "square",
			},
		},
	},
	background: {
		aspect: "landscape",
		purposes: {
			scenery: {
				framing: "Background art. Outdoor scenery only, no people, wide shot.",
				aspect: "landscape",
			},
			interior: {
				framing: "Background art. An interior only, no people, wide shot.",
				aspect: "landscape",
			},
		},
	},
	item: {
		aspect: "square",
		purposes: {
			object: {
				framing:
					"Item art. A single object, centered and wholly visible, on a plain solid background.",
				aspect: "square",
			},
			object_views: {
				framing:
					"Item design sheet. The same object shown from the front, the side and the back, side by side at the same scale, on a plain white background.",
				aspect: "landscape",
			},
		},
	},
	general: {
		aspect: "square",
		purposes: {},
	},
} as const satisfies Record<string, ImageUseSpec>;

/** The name of a use in {@link IMAGE_USES}. */
export type ImageUse = keyof typeof IMAGE_USES;

/** The ID of a purpose of any use in {@link IMAGE_USES}. */
export type ImagePurpose = {
	[Use in ImageUse]: keyof (typeof IMAGE_USES)[Use]["purposes"];
}[ImageUse];

/** Every use, in the order of {@link IMAGE_USES}. */
export const IMAGE_USE_NAMES = Object.keys(IMAGE_USES) as ImageUse[];

/** Every purpose ID of every use, in the order of {@link IMAGE_USES}. */
export const IMAGE_PURPOSE_IDS = IMAGE_USE_NAMES.flatMap(
	(use) => Object.keys(IMAGE_USES[use].purposes) as ImagePurpose[],
);

/** Returns the purposes of `use`, keyed by ID. */
export function purposesOf(use: ImageUse): Record<string, ImagePurposeSpec> {
	return IMAGE_USES[use].purposes;
}

/**
 * Returns the purpose `purpose` of `use`, or `null` when `use` has no purpose of that ID (or `purpose` is `null`).
 */
export function findPurpose(
	use: ImageUse,
	purpose: string | null,
): ImagePurposeSpec | null {
	if (purpose === null || !Object.hasOwn(purposesOf(use), purpose)) {
		return null;
	}
	return purposesOf(use)[purpose] ?? null;
}

/** Whether `use` has purposes to pick from, so that a call without one is asked about rather than drawn. */
export function hasPurposes(use: ImageUse): boolean {
	return Object.keys(purposesOf(use)).length > 0;
}

/** A use and its purpose (`null` for a use without purposes): what the requester picks as one choice. */
export interface ImageTarget {
	use: ImageUse;
	purpose: string | null;
}

/** One choice of {@link targetsOf}. */
export interface ImageChoice {
	value: string;
	label: string;
	target: ImageTarget;
}

/**
 * Returns the choices of `uses`, in order: each purpose of a use, or the use itself when it has none. `value` is
 * what {@link findTarget} reads back, and `label` names the purpose alone, in `locale`.
 */
export function targetsOf(
	uses: readonly ImageUse[],
	locale: Locale,
): ImageChoice[] {
	const words = imageWords(locale);
	return targets(uses).map(({ value, target }) => ({
		value,
		label:
			target.purpose === null
				? words.uses[target.use]
				: words.purposes[target.purpose as ImagePurpose],
		target,
	}));
}

/** Returns the choice of {@link targetsOf} whose value is `value`, or `null` when there is none. */
export function findTarget(value: string): ImageTarget | null {
	return (
		targets(IMAGE_USE_NAMES).find((choice) => choice.value === value)?.target ??
		null
	);
}

function targets(
	uses: readonly ImageUse[],
): { value: string; target: ImageTarget }[] {
	return uses.flatMap((use): { value: string; target: ImageTarget }[] =>
		hasPurposes(use)
			? Object.keys(purposesOf(use)).map((purpose) => ({
					value: purpose,
					target: { use, purpose },
				}))
			: [{ value: use, target: { use, purpose: null } }],
	);
}

/** Whether `value` names a use in {@link IMAGE_USES}. */
export function isImageUse(value: string): value is ImageUse {
	return Object.hasOwn(IMAGE_USES, value);
}
