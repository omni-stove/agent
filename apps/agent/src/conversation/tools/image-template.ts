import type { Locale } from "../../i18n/locale";
import { imageWords } from "../../images/messages";
import { imageTemplateWords } from "../../images/template-messages";
import {
	type ImageTemplate,
	type ImageTemplateStore,
	normalizeTemplateName,
} from "../../images/templates";
import {
	IMAGE_ASPECTS,
	IMAGE_USE_NAMES,
	type ImageAspect,
	type ImageUse,
	isImageUse,
} from "../../images/uses";
import type { ConversationTool, ToolContext } from "../../types";
import { ToolError } from "../errors";

/** What `image_template` does with the workspace's templates. */
export type ImageTemplateOperation =
	| "save"
	| "update"
	| "list"
	| "delete"
	| "set_default"
	| "clear_default";

const OPERATIONS: readonly ImageTemplateOperation[] = [
	"save",
	"update",
	"list",
	"delete",
	"set_default",
	"clear_default",
];

/** The longest name of a template, in characters. */
export const MAX_TEMPLATE_NAME_LENGTH = 50;

/** The longest description of a template, in characters. */
// Room for a whole prompt with blanks, while the answer of `writeImagePrompt`, which repeats it, stays within its tokens.
export const MAX_TEMPLATE_DESCRIPTION_LENGTH = 4000;

const LISTED_DESCRIPTION_LENGTH = 100;

/**
 * The input of `image_template`, as the model sends it. `name` is read by all but `list` and `clear_default`; the rest by `save`, where one
 * left out is left to each request, and by `update`, where one left out stays as it is.
 */
export interface ImageTemplateInput {
	operation: ImageTemplateOperation;
	name?: string;
	use?: ImageUse;
	description?: string;
	aspect?: ImageAspect;
}

/** What `image_template` returns to the model: the line to post, and the templates it is about. */
export interface ImageTemplateOutput {
	reply: string;
	templates: ImageTemplate[];
}

/**
 * Builds the conversation tool `image_template`, with which anyone in the workspace keeps what its images are drawn with
 * again and again (the use, the art style, the shape) under a name that `generate_image` takes as
 * `template`:
 *
 * - `save` adds one; a name already taken is refused, so that nobody's template is overwritten unasked.
 * - `update` changes the fields given and keeps the rest.
 * - `list` returns the workspace's.
 * - `delete` removes one and replies with what it was, so that it can be saved again. Channels whose default it was have none then.
 * - `set_default` makes one the default of the turn's channel, in place of the one before, and `clear_default` leaves the
 *   channel without one.
 *
 * Register it in the turn's `ToolRegistry` together with `generate_image`.
 *
 * @param deps `templates` are those of the workspace, with the default of the turn's channel.
 * @throws {ToolError} From `run`, when the input cannot be read for its operation, the name is longer than
 *   {@link MAX_TEMPLATE_NAME_LENGTH} or the description than {@link MAX_TEMPLATE_DESCRIPTION_LENGTH} characters, the name
 *   is taken (`save`) or no template has it (`update`, `delete`, `set_default`); the model can fix each.
 * @feature image_template
 */
export function imageTemplateTool(deps: {
	templates: ImageTemplateStore;
}): ConversationTool<ImageTemplateInput, ImageTemplateOutput> {
	const { templates } = deps;
	return {
		name: "image_template",
		description: [
			"Keep the workspace's image templates, shared by all its channels: what images are drawn with again and again, under a name.",
			"save adds one, update changes the fields given of an existing one, list returns them all, delete removes one, set_default has this channel draw with one unless a request says otherwise, clear_default undoes that.",
			"Take the contents from the posts, or from the image of the thread they point at; ask only for a name when the posts give none.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
				},
				name: {
					type: "string",
					maxLength: MAX_TEMPLATE_NAME_LENGTH,
					description:
						"For save, update, delete and set_default: the template's name, as the user calls it.",
				},
				use: {
					type: "string",
					enum: IMAGE_USE_NAMES,
					description:
						"For save and update: what kind of image it is for; general for what is none of the others. Leave out when the thread does not tell.",
				},
				description: {
					type: "string",
					maxLength: MAX_TEMPLATE_DESCRIPTION_LENGTH,
					description:
						"For save and update: what every image drawn with it has in common (art style, colours, mood, composition), in the posts' language. Leave out the subject of a single image unless the user wants it in every one. A prompt the user gives to keep goes in word for word, its line breaks and its [blanks] included: they are filled for each image. On update, the whole new text.",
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
					return saveTemplate(templates, input, context);
				case "update":
					return update(templates, input, context);
				case "list":
					return listTemplates(templates, context.locale);
				case "delete":
					return deleteTemplate(templates, input.name, context.locale);
				case "set_default":
					return setDefault(templates, input, context);
				case "clear_default":
					return clearDefault(templates, context.locale);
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

/**
 * Adds the template `input` gives to `templates`, for the tool's `save` and for the form that saves one.
 *
 * @throws {ToolError} When the name is missing, too long or taken, the description is too long, or `input` gives nothing
 *   to keep.
 */
export async function saveTemplate(
	templates: Pick<ImageTemplateStore, "create">,
	input: Omit<ImageTemplateInput, "operation">,
	{ locale, user }: Pick<ToolContext, "locale" | "user">,
): Promise<ImageTemplateOutput & { templates: [ImageTemplate] }> {
	const words = imageTemplateWords(locale);
	const name = requireName(input.name, locale);
	const contents = readContents(input, locale);
	if (contents === null) {
		throw new ToolError(words.empty);
	}
	const template: ImageTemplate = { name, ...contents };
	if (!(await templates.create(template, user))) {
		throw new ToolError(words.exists(name));
	}
	return {
		reply: words.saved(name, summaryOf(template, locale, true)),
		templates: [template],
	};
}

/**
 * Replaces the contents of the template `input` names with what `input` gives, a field left out becoming open, for the
 * form that edits one. Unlike the tool's `update`, which keeps what is left out, the form shows every field.
 *
 * @throws {ToolError} When the description is too long, `input` gives nothing to keep, or no template has the name.
 */
export async function replaceTemplate(
	templates: Pick<ImageTemplateStore, "update" | "list">,
	input: Omit<ImageTemplateInput, "operation">,
	{ locale, user }: Pick<ToolContext, "locale" | "user">,
): Promise<ImageTemplateOutput & { templates: [ImageTemplate] }> {
	const words = imageTemplateWords(locale);
	const name = requireName(input.name, locale);
	const contents = readContents(input, locale);
	if (contents === null) {
		throw new ToolError(words.empty);
	}
	const template: ImageTemplate = { name, ...contents };
	if (!(await templates.update(template, user))) {
		throw await notFound(templates, name, locale);
	}
	return {
		reply: words.updated(name, summaryOf(template, locale, true)),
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
	const template: ImageTemplate = {
		name: before.name,
		use: given.use ?? before.use,
		description: given.description ?? before.description,
		aspect: given.aspect ?? before.aspect,
	};
	if (!(await templates.update(template, user))) {
		throw await notFound(templates, name, locale);
	}
	return {
		reply: words.updated(template.name, summaryOf(template, locale, true)),
		templates: [template],
	};
}

/**
 * Lists the templates of `templates`, marking the default of its channel, for the tool's `list` and for the modal that
 * picks one to edit.
 */
export async function listTemplates(
	templates: Pick<ImageTemplateStore, "list" | "findDefault">,
	locale: Locale,
): Promise<ImageTemplateOutput> {
	const words = imageTemplateWords(locale);
	const [all, byDefault] = await Promise.all([
		templates.list(),
		templates.findDefault(),
	]);
	return {
		reply:
			all.length === 0
				? words.none
				: [
						words.listed(all.length),
						...all.map((template) =>
							words.listLine(
								template.name,
								summaryOf(template, locale, true),
								template.name === byDefault?.name,
							),
						),
					].join("\n"),
		templates: all,
	};
}

/**
 * Deletes the template `name` of `templates`, for the tool's `delete` and for the modal that deletes one, and replies
 * with what it was, so that it can be saved again.
 *
 * @throws {ToolError} When the name is missing or too long, or no template has it, with the names there are.
 */
export async function deleteTemplate(
	templates: Pick<ImageTemplateStore, "delete" | "list">,
	name: unknown,
	locale: Locale,
): Promise<ImageTemplateOutput & { templates: [ImageTemplate] }> {
	const key = requireName(name, locale);
	const template = await templates.delete(key);
	if (template === null) {
		throw await notFound(templates, key, locale);
	}
	return {
		reply: imageTemplateWords(locale).deleted(
			template.name,
			summaryOf(template, locale),
		),
		templates: [template],
	};
}

async function setDefault(
	templates: ImageTemplateStore,
	input: ImageTemplateInput,
	{ locale, user }: ToolContext,
): Promise<ImageTemplateOutput> {
	const name = requireName(input.name, locale);
	const template = await requireTemplate(templates, name, locale);
	if (!(await templates.setDefault(name, user))) {
		throw await notFound(templates, name, locale);
	}
	return {
		reply: imageTemplateWords(locale).defaultSet(
			template.name,
			summaryOf(template, locale, true),
		),
		templates: [template],
	};
}

async function clearDefault(
	templates: ImageTemplateStore,
	locale: Locale,
): Promise<ImageTemplateOutput> {
	const words = imageTemplateWords(locale);
	return {
		reply: (await templates.clearDefault())
			? words.defaultCleared
			: words.noDefault,
		templates: [],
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

/** Reads what `input` gives for a template; `null` when it gives nothing. */
function readContents(
	input: Omit<ImageTemplateInput, "operation">,
	locale: Locale,
): Omit<ImageTemplate, "name"> | null {
	const words = imageTemplateWords(locale);
	const use =
		typeof input.use === "string" && isImageUse(input.use) ? input.use : null;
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
		: { use, description, aspect };
}

/** Writes what `template` fixes as one line, for the modal that asks before it is deleted; its description is cut short. */
export function templateSummary(
	template: ImageTemplate,
	locale: Locale,
): string {
	return summaryOf(template, locale, true);
}

/** Writes what `template` fixes as one line; `clipped` cuts its description short, where the user need not see all of it. */
function summaryOf(
	template: ImageTemplate,
	locale: Locale,
	clipped = false,
): string {
	const description = template.description?.replace(/\s+/g, " ") ?? null;
	return [
		...(template.use === null ? [] : [imageWords(locale).uses[template.use]]),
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
