import type { Locale } from "../../i18n/locale";
import { orderLabel } from "../../images/draw";
import { imageWords } from "../../images/messages";
import {
	findPurpose,
	findTarget,
	IMAGE_ASPECTS,
	IMAGE_PURPOSE_IDS,
	IMAGE_USE_NAMES,
	type ImageAspect,
	type ImageUse,
	isImageUse,
} from "../../images/purposes";
import { imageTemplateWords } from "../../images/template-messages";
import {
	type ImageTemplate,
	type ImageTemplateStore,
	normalizeTemplateName,
} from "../../images/templates";
import type { ConversationTool, ToolContext } from "../../types";
import { ToolError } from "../errors";

/** What `image_template` does with the channel's templates. */
export type ImageTemplateOperation = "save" | "update" | "list" | "delete";

const OPERATIONS: readonly ImageTemplateOperation[] = [
	"save",
	"update",
	"list",
	"delete",
];

/** The longest name of a template, in characters. */
export const MAX_TEMPLATE_NAME_LENGTH = 50;

/** The longest description of a template, in characters. */
// The form prefilled with it takes 3000, of which the rest is for what to draw.
export const MAX_TEMPLATE_DESCRIPTION_LENGTH = 1000;

const LISTED_DESCRIPTION_LENGTH = 100;

/**
 * The input of `image_template`, as the model sends it. `name` is read by all but `list`; the rest by `save`, where one
 * left out is left to each request, and by `update`, where one left out stays as it is.
 */
export interface ImageTemplateInput {
	operation: ImageTemplateOperation;
	name?: string;
	use?: ImageUse;
	purpose?: string;
	description?: string;
	aspect?: ImageAspect;
}

/** What `image_template` returns to the model: the line to post, and the templates it is about. */
export interface ImageTemplateOutput {
	reply: string;
	templates: ImageTemplate[];
}

/**
 * Builds the conversation tool `image_template`, with which anyone in the channel keeps what its images are drawn with
 * again and again (the use, the purpose, the art style, the shape) under a name that `generate_image` takes as
 * `template`:
 *
 * - `save` adds one; a name already taken is refused, so that nobody's template is overwritten unasked.
 * - `update` changes the fields given and keeps the rest.
 * - `list` returns the channel's.
 * - `delete` removes one and replies with what it was, so that it can be saved again.
 *
 * Register it in the turn's `ToolRegistry` together with `generate_image`.
 *
 * @param deps `templates` are those of the turn's channel.
 * @throws {ToolError} From `run`, when the input cannot be read for its operation, the name is taken (`save`) or no
 *   template has it (`update`, `delete`); the model can fix each.
 */
export function imageTemplateTool(deps: {
	templates: ImageTemplateStore;
}): ConversationTool<ImageTemplateInput, ImageTemplateOutput> {
	const { templates } = deps;
	return {
		name: "image_template",
		description: [
			"Keep this channel's image templates: what its images are drawn with again and again, under a name.",
			"save adds one, update changes the fields given of an existing one, list returns them all, delete removes one.",
			"Take the contents from the posts, or from the image of the thread they point at; ask only for a name when the posts give none.",
			"Post `reply` as the result.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
					description:
						"save: add a template; update: change one; list: this channel's templates; delete: remove one.",
				},
				name: {
					type: "string",
					maxLength: MAX_TEMPLATE_NAME_LENGTH,
					description:
						"For save, update and delete: the template's name, as the user calls it.",
				},
				use: {
					type: "string",
					enum: IMAGE_USE_NAMES,
					description:
						"For save and update: what kind of image it is for; general for what is none of the others. Leave out when the thread does not tell.",
				},
				purpose: {
					type: "string",
					enum: IMAGE_PURPOSE_IDS,
					description: "For save and update: only a purpose the thread names.",
				},
				description: {
					type: "string",
					maxLength: MAX_TEMPLATE_DESCRIPTION_LENGTH,
					description:
						"For save and update: what every image drawn with it has in common (art style, colours, mood, composition), in the posts' language. Leave out the subject of a single image unless the user wants it in every one. On update, the whole new text.",
				},
				aspect: {
					type: "string",
					enum: IMAGE_ASPECTS,
					description: "For save and update: the shape the user asked for.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "save":
					return save(templates, input, context);
				case "update":
					return update(templates, input, context);
				case "list":
					return list(templates, context.locale);
				case "delete":
					return remove(templates, input, context.locale);
				default:
					throw new ToolError(
						imageTemplateWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}

/**
 * Returns the template `name` of `templates`, for an operation on it or a drawing with it.
 *
 * @throws {ToolError} When there is none, with the names there are, so that the model can call again with the one meant.
 */
export async function requireTemplate(
	templates: Pick<ImageTemplateStore, "find" | "list">,
	name: string,
	locale: Locale,
): Promise<ImageTemplate> {
	const template = await templates.find(name);
	if (template === null) {
		throw await notFound(templates, name, locale);
	}
	return template;
}

async function save(
	templates: ImageTemplateStore,
	input: ImageTemplateInput,
	{ locale, user }: ToolContext,
): Promise<ImageTemplateOutput> {
	const words = imageTemplateWords(locale);
	const name = requireName(input.name, locale);
	const contents = readContents(input, locale);
	if (contents === null) {
		throw new ToolError(words.empty);
	}
	const template = { name, ...contents };
	if (!(await templates.create(template, user))) {
		throw new ToolError(words.exists(name));
	}
	return {
		reply: words.saved(name, summaryOf(template, locale)),
		templates: [template],
	};
}

async function update(
	templates: ImageTemplateStore,
	input: ImageTemplateInput,
	{ locale, user }: ToolContext,
): Promise<ImageTemplateOutput> {
	const words = imageTemplateWords(locale);
	const name = requireName(input.name, locale);
	const before = await requireTemplate(templates, name, locale);
	const given = readContents(input, locale);
	if (given === null) {
		throw new ToolError(words.nothingToChange);
	}
	const use = given.use ?? before.use;
	const template: ImageTemplate = {
		name: before.name,
		use,
		purpose: given.purpose ?? (use === before.use ? before.purpose : null),
		description: given.description ?? before.description,
		aspect: given.aspect ?? before.aspect,
	};
	if (!(await templates.update(template, user))) {
		throw await notFound(templates, name, locale);
	}
	return {
		reply: words.updated(template.name, summaryOf(template, locale)),
		templates: [template],
	};
}

async function list(
	templates: ImageTemplateStore,
	locale: Locale,
): Promise<ImageTemplateOutput> {
	const words = imageTemplateWords(locale);
	const all = await templates.list();
	return {
		reply:
			all.length === 0
				? words.none
				: [
						words.listed(all.length),
						...all.map((template) =>
							words.listLine(template.name, summaryOf(template, locale, true)),
						),
					].join("\n"),
		templates: all,
	};
}

async function remove(
	templates: ImageTemplateStore,
	input: ImageTemplateInput,
	locale: Locale,
): Promise<ImageTemplateOutput> {
	const name = requireName(input.name, locale);
	const template = await templates.delete(name);
	if (template === null) {
		throw await notFound(templates, name, locale);
	}
	return {
		reply: imageTemplateWords(locale).deleted(
			template.name,
			summaryOf(template, locale),
		),
		templates: [template],
	};
}

async function notFound(
	templates: Pick<ImageTemplateStore, "list">,
	name: string,
	locale: Locale,
): Promise<ToolError> {
	const names = (await templates.list()).map((each) => each.name);
	return new ToolError(imageTemplateWords(locale).notFound(name, names));
}

function requireName(value: unknown, locale: Locale): string {
	const words = imageTemplateWords(locale);
	const name = typeof value === "string" ? normalizeTemplateName(value) : "";
	if (name === "") {
		throw new ToolError(words.nameMissing);
	}
	if (name.length > MAX_TEMPLATE_NAME_LENGTH) {
		throw new ToolError(words.nameTooLong(MAX_TEMPLATE_NAME_LENGTH));
	}
	return name;
}

/** Reads what `input` gives for a template, the use of a purpose given alone filled in; `null` when it gives nothing. */
function readContents(
	input: ImageTemplateInput,
	locale: Locale,
): Omit<ImageTemplate, "name"> | null {
	const words = imageTemplateWords(locale);
	const purpose =
		typeof input.purpose === "string" && input.purpose !== ""
			? input.purpose
			: null;
	const use =
		typeof input.use === "string" && isImageUse(input.use)
			? input.use
			: purpose === null
				? null
				: (findTarget(purpose)?.use ?? null);
	if (
		purpose !== null &&
		(use === null || findPurpose(use, purpose) === null)
	) {
		throw new ToolError(words.purposeOfOtherUse(purpose));
	}
	const description =
		typeof input.description === "string"
			? input.description.trim() || null
			: null;
	if (
		description !== null &&
		description.length > MAX_TEMPLATE_DESCRIPTION_LENGTH
	) {
		throw new ToolError(
			words.descriptionTooLong(MAX_TEMPLATE_DESCRIPTION_LENGTH),
		);
	}
	const aspect = IMAGE_ASPECTS.find((each) => each === input.aspect) ?? null;
	return use === null && description === null && aspect === null
		? null
		: { use, purpose, description, aspect };
}

/** Writes what `template` fixes as one line; `clipped` cuts its description short, for a list of many. */
function summaryOf(
	template: ImageTemplate,
	locale: Locale,
	clipped = false,
): string {
	const description = template.description?.replace(/\s+/g, " ") ?? null;
	return [
		...(template.use === null ? [] : [orderLabel(template, locale)]),
		...(template.aspect === null
			? []
			: [imageWords(locale).aspects[template.aspect]]),
		...(description === null
			? []
			: [
					clipped && description.length > LISTED_DESCRIPTION_LENGTH
						? `${description.slice(0, LISTED_DESCRIPTION_LENGTH)}…`
						: description,
				]),
	].join(imageTemplateWords(locale).separator);
}
