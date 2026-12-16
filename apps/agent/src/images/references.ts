import type { Locale } from "../i18n/locale";
import type { ImageGenerator } from "./generators";
import { imageWords } from "./messages";

/**
 * How a reference image is used: `edit` changes that very image, `subject` draws the same character or object,
 * `composition` follows its layout and pose. An art style is given in the description instead.
 */
export type ReferenceRole = "edit" | "subject" | "composition";

/** Every {@link ReferenceRole}, in the order `generate_image`'s schema lists them. */
export const REFERENCE_ROLES: readonly ReferenceRole[] = [
	"edit",
	"subject",
	"composition",
];

/** The roles the form of an image request offers; an edit needs no form. */
export const FORM_ROLES: readonly ReferenceRole[] = REFERENCE_ROLES.filter(
	(role) => role !== "edit",
);

/** A reference of an image order: the number of an image of the thread (`ThreadImageStore`), and how it is used. */
export interface ImageReference {
	image: number;
	role: ReferenceRole;
}

/** A reference image's bytes, as a generator sends them. */
export interface ReferenceImage {
	data: Uint8Array;
	/** One of {@link REFERENCE_TYPES}. */
	mimeType: string;
}

/** The MIME types taken as references, which every provider reads. */
export const REFERENCE_TYPES: readonly string[] = [
	"image/png",
	"image/jpeg",
	"image/webp",
];

/** The most references of one order. */
export const MAX_REFERENCES = 4;

/** The most bytes the references of one order may have together. */
// Gemini takes 20 MB a request, and base64 makes the bytes 4/3 as many.
export const MAX_REFERENCE_BYTES = 14 * 1024 * 1024;

/** Why an order's references cannot be used; `message` is in the thread's language, for the user. */
export class ImageReferenceError extends Error {
	override readonly name = "ImageReferenceError";
}

const ROLE_PROMPTS: Record<ReferenceRole, string> = {
	edit: "the image to edit. Change only what the description says and keep everything else as it is.",
	subject:
		"the subject. Draw the same character or object, with the same features, colors and details.",
	composition: "the composition only. Follow its layout and poses.",
};

/** Returns the part of the prompt that tells the model what each of `references` is for, in the order they are sent. */
export function referencePrompt(references: readonly ImageReference[]): string {
	return [
		"Reference images, in order:",
		...references.map(
			({ role }, index) => `${index + 1}. ${ROLE_PROMPTS[role]}`,
		),
	].join("\n");
}

/** Whether `references` ask for an existing image to be changed, which then keeps its own framing and shape. */
export function isEdit(references: readonly ImageReference[]): boolean {
	return references.some(({ role }) => role === "edit");
}

/**
 * Checks that `generator` can use `references`.
 *
 * @param label What the image is called in the thread.
 * @param locale The thread's language, which the reason is in.
 * @throws {ImageReferenceError} When its model takes no references, not as many (never more than
 *   {@link MAX_REFERENCES}), or not for their roles.
 * @feature generate_image
 */
export function checkReferences(
	generator: ImageGenerator,
	references: readonly ImageReference[],
	label: string,
	locale: Locale,
): void {
	if (references.length === 0) {
		return;
	}
	const words = imageWords(locale).references;
	const support = generator.references;
	if (support === undefined) {
		throw new ImageReferenceError(words.unsupported(label));
	}
	const max = Math.min(support.max, MAX_REFERENCES);
	if (references.length > max) {
		throw new ImageReferenceError(words.tooMany(label, max));
	}
	const { roles } = support;
	if (
		roles !== undefined &&
		references.some(({ role }) => !roles.includes(role))
	) {
		throw new ImageReferenceError(words.repaintOnly(label));
	}
}
