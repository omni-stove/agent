import type { Locale } from "../../i18n/locale";
import { referenceFields } from "../../images/card";
import { type DrawImageDeps, drawImage, orderLabel } from "../../images/draw";
import {
	ImageGenerationError,
	type ImageGenerator,
} from "../../images/generators";
import { imageWords } from "../../images/messages";
import {
	checkReferences,
	type ImageReference,
	ImageReferenceError,
	isEdit,
	MAX_REFERENCES,
	REFERENCE_ROLES,
} from "../../images/references";
import type { ImageRequestStore } from "../../images/store";
import type { ImageTemplateStore } from "../../images/templates";
import type { ThreadImageStore } from "../../images/thread-images";
import {
	fallbackUse,
	IMAGE_ASPECTS,
	IMAGE_USE_NAMES,
	type ImageAspect,
	type ImageUse,
} from "../../images/uses";
import type {
	ConversationTool,
	GeneratedImagesPost,
	ImageRequestPost,
} from "../../types";
import { ToolError } from "../errors";
import { requireTemplate } from "./image-template";

/** The input of `generate_image`, as the model sends it: what the thread says, and nothing else. */
export interface GenerateImageInput {
	use?: ImageUse;
	/** What to draw, in the posts' language. */
	description?: string;
	aspect?: ImageAspect;
	/** Images of the thread to draw from, by their numbers in `<images>`. */
	references?: ImageReference[];
	/** The name of one of the workspace's image templates; what the call gives goes before what the template says. */
	template?: string;
	/** The posts ask to draw without a template, the channel's default included. */
	without_template?: boolean;
	/** The posts ask to draw from an image that is not posted yet. */
	wants_reference?: boolean;
}

/**
 * What `generate_image` returns: `drawn` with the image's post, `awaiting_details` with the card on which the
 * requester fills in the rest, or `needs_description` with what the model does `next` for an edit, `needs_reference`
 * where the form cannot take files, or `needs_roles` where the form cannot ask how the posts' images are
 * used. `drawn` has `template`, the name of the one drawn with, if any, and `next` when the posts' images could not be used. `posts` go to the thread; the model sees the rest.
 */
export type GenerateImageOutput =
	| {
			status: "drawn";
			use: ImageUse;
			template?: string;
			posts: [GeneratedImagesPost];
			next?: string;
	  }
	| {
			status: "awaiting_details";
			use: ImageUse | null;
			posts: [ImageRequestPost];
	  }
	| {
			status: "needs_description" | "needs_reference" | "needs_roles";
			next: string;
	  };

/** What {@link generateImageTool} works with. */
export interface GenerateImageDeps {
	/** The generator of each use set up (`imageGeneratorsFrom`); a use left out is answered as not set up. */
	generators: Partial<Record<ImageUse, ImageGenerator>>;
	/**
	 * The thread's image requests, where one lacking details waits for the requester, and one drawn at once keeps its
	 * prompt for drawing it again.
	 */
	requests: Pick<ImageRequestStore, "create" | "recordDrawn">;
	/** Writes the English description to draw (`writeImagePrompt`). */
	writePrompt: DrawImageDeps["writePrompt"];
	/** The thread's images, which references name. */
	images: Pick<ThreadImageStore, "find" | "idsOf">;
	loadReference: DrawImageDeps["loadReference"];
	/** The image templates of the workspace, which `template` names, and the default of the turn's channel. */
	templates: Pick<ImageTemplateStore, "find" | "list" | "findDefault">;
	/** Defaults to `crypto.randomUUID`. */
	newId?: () => string;
}

/**
 * Builds the conversation tool `generate_image`, which draws one image of a use of `IMAGE_USES` with the model the
 * deployment set for that use, and posts it to the thread.
 *
 * An edit of an image of the thread needs its description alone, and is drawn for the use that image was drawn for
 * unless the call says otherwise. When a call gives the description and the template is settled, the image is drawn at
 * once ({@link drawImage}), unless an image to draw from is still to be given, or the posts' own images include one
 * that is not in `references` and the use's model takes references; the request is then recorded as drawn with the prompt
 * it was drawn from, which the card under the image draws again. Otherwise the request is recorded in the thread and its card asks the requester for the
 * rest; the thread draws it once they fill it in.
 *
 * With `template`, or else the channel's default, the shape the call leaves out is the template's, and the call's
 * description is worked into the template's, whose blanks are filled to fit it. The use is that of a template the call
 * names, else the call's, else the default's, else {@link fallbackUse}. A call that does not say what to draw still asks for it, with the
 * template picked on the form. When the call names no template and the channel has no default, the form is shown even if
 * nothing else is missing, so that the requester picks one, unless the workspace has none;
 * `without_template` draws with none. An edit keeps the use and shape of the image it changes, so it takes only the description, and only of a
 * template the call names.
 *
 * @throws ToolError (from `run`) when the workspace has no template of that name, when a reference is not an image of the thread or cannot be used, when the use, or every use, has no model set up, or the service refuses or fails.
 * @feature generate_image
 */
export function generateImageTool(
	deps: GenerateImageDeps,
): ConversationTool<GenerateImageInput, GenerateImageOutput> {
	return {
		name: "generate_image",
		description:
			"Draw one image. Call it as soon as the posts ask for an image, however little they say about it: give only what the thread says, and the requester fills in the rest on a card. Do not ask for any of it yourself unless a result says so.",
		inputSchema: {
			type: "object",
			properties: {
				use: {
					type: "string",
					enum: IMAGE_USE_NAMES,
					description:
						"What kind of image it is; general for what is none of the others. Leave out when the thread does not tell.",
				},
				description: {
					type: "string",
					description:
						"What to draw, in the posts' language, with every detail the thread gives, the art style included. Leave out when the thread says no more than the use or the template.",
				},
				aspect: {
					type: "string",
					enum: IMAGE_ASPECTS,
					description: "The shape the user asked for.",
				},
				references: {
					type: "array",
					maxItems: MAX_REFERENCES,
					description:
						"The images in <images> to draw from, when the posts ask to use or change one. None is taken for its art style alone: leave such an image out, and tell the user to give the style in words.",
					items: {
						type: "object",
						properties: {
							image: {
								type: "integer",
								description: "Its number in <images>.",
							},
							role: {
								type: "string",
								enum: REFERENCE_ROLES,
								description:
									"edit: change this image. subject: draw the same character or object anew. composition: take its layout and pose.",
							},
						},
						required: ["image", "role"],
						additionalProperties: false,
					},
				},
				template: {
					type: "string",
					description:
						"The name of the image template the posts ask to draw with, as they call it. Then give only what they say besides it: the template fills in the rest. Leave out when they name none: the requester picks one, or the channel's default is used.",
				},
				without_template: {
					type: "boolean",
					description: "True only when the posts say to use no template.",
				},
				wants_reference: {
					type: "boolean",
					description:
						"True only when the posts say they want to give an image to draw from that is not in <images>.",
				},
			},
			additionalProperties: false,
		},
		async run(input, context) {
			const references = input.references ?? [];
			const sources = references.map(({ image }) => {
				const source = deps.images.find(image);
				if (source === null) {
					throw new ToolError(
						imageWords(context.locale).references.notFound(image),
					);
				}
				return source;
			});
			const edit = isEdit(references);
			const wantsReference = input.wants_reference === true && !edit;
			const unassigned = deps.images
				.idsOf(context.files)
				.filter((id) => !references.some(({ image }) => image === id));
			const fields = referenceFields(
				context.user.platform,
				references.length + unassigned.length,
			);
			if (wantsReference && !fields.upload) {
				return {
					status: "needs_reference",
					next: "Ask in one short sentence to post the image to draw from in this thread, and nothing else. Call generate_image again once it is posted.",
				};
			}
			const template = input.template?.trim()
				? await requireTemplate(deps.templates, input.template, context.locale)
				: edit || input.without_template === true
					? null
					: await deps.templates.findDefault();
			const unpicked =
				template === null &&
				!edit &&
				input.without_template !== true &&
				(await deps.templates.list()).length > 0;
			const edited = sources.find(
				(_, index) => references[index]?.role === "edit",
			);
			const saidUse = input.use ?? null;
			const templateUse = template?.use ?? null;
			const known = edit
				? (saidUse ?? edited?.use ?? null)
				: input.template?.trim()
					? (templateUse ?? saidUse)
					: (saidUse ?? templateUse);
			// While the requester has yet to pick a template, its use may be any.
			const use = known ?? (unpicked ? null : fallbackUse(deps.generators));
			const uses =
				use === null
					? IMAGE_USE_NAMES.filter((name) => deps.generators[name])
					: [use];
			const generator = use === null ? undefined : deps.generators[use];
			if (use === null ? uses.length === 0 : generator === undefined) {
				const words = imageWords(context.locale);
				throw new ToolError(
					words.noModel(use === null ? null : words.uses[use]),
					{ final: true },
				);
			}
			const subject = input.description?.trim() || null;
			// An edit may say no more than which template to follow.
			const description =
				subject ?? (edit ? (template?.description ?? null) : null);
			const aspect = input.aspect ?? (edit ? null : (template?.aspect ?? null));
			if (use !== null && generator !== undefined) {
				try {
					checkReferences(
						generator,
						// The role every model with references takes stands in for the image still to be given.
						wantsReference
							? [...references, { image: 0, role: "composition" }]
							: references,
						orderLabel({ use }, context.locale),
						context.locale,
					);
				} catch (error) {
					throw asToolError(error);
				}
			}
			const undecided =
				unassigned.length > 0 &&
				uses.some((name) => deps.generators[name]?.references !== undefined);
			if (description === null && edit) {
				return {
					status: "needs_description",
					next: "Ask only what to change (in Japanese: 「どこを変えますか？」), in one short question. Do not ask for the use, the template, the art style or the shape. Call generate_image again with the answer.",
				};
			}
			if (undecided && (edit || !fields.list)) {
				return {
					status: "needs_roles",
					next: `Ask in one short question how to use the posted images ${unassigned.join(", ")} of <images>: the same subject, the composition, or not at all; an art style has to be given in words. Call generate_image again only once the user has answered.`,
				};
			}
			if (
				use === null ||
				generator === undefined ||
				description === null ||
				unpicked ||
				wantsReference ||
				undecided
			) {
				// Only what the thread said is kept, so that picking another template on the form leaves nothing of this one.
				const request = deps.requests.create({
					use: saidUse,
					description: subject,
					aspect: input.aspect ?? null,
					template: template?.name ?? null,
					references,
					offeredImages: unassigned,
					requestedBy: context.user,
				});
				return {
					status: "awaiting_details",
					use,
					posts: [{ kind: "image_request", request }],
				};
			}
			const order = {
				use,
				description,
				template: subject === null ? null : (template?.description ?? null),
				prompt: null,
				aspect,
				references,
			};
			const drawDeps: DrawImageDeps = {
				generator,
				writePrompt: deps.writePrompt,
				loadReference: deps.loadReference,
				...(deps.newId === undefined ? {} : { newId: deps.newId }),
			};
			try {
				const drawn = await drawImage(drawDeps, order, context.locale);
				const request = deps.requests.recordDrawn({
					use,
					description,
					aspect: order.aspect,
					template: template?.name ?? null,
					references,
					prompt: drawn.prompt,
					requestedBy: context.user,
				});
				return {
					status: "drawn",
					use,
					...(template === null ? {} : { template: template.name }),
					posts: [{ ...drawn.post, request }],
					...(unassigned.length === 0
						? {}
						: {
								next: "Tell the user in one short sentence that the posted images were not used, as the model that drew this takes no reference images.",
							}),
				};
			} catch (error) {
				if (!(error instanceof ImageGenerationError)) {
					throw asToolError(error);
				}
				console.error("generate_image", error);
				throw new ToolError(
					imageFailureMessage(
						error,
						orderLabel({ use }, context.locale),
						context.locale,
					),
					{ final: true },
				);
			}
		},
	};
}

function asToolError(error: unknown): unknown {
	return error instanceof ImageReferenceError
		? new ToolError(error.message, { final: true })
		: error;
}

/** What the thread is told, in its `locale`, when drawing an image labelled `label` failed with `error`. */
export function imageFailureMessage(
	error: ImageGenerationError,
	label: string,
	locale: Locale,
): string {
	return imageWords(locale)[error.kind](label);
}
