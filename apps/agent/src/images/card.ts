import {
	Actions,
	Button,
	Card,
	type CardElement,
	CardText,
	Modal,
	type ModalElement,
	Select,
	SelectOption,
	TextInput,
} from "chat";
import { MAX_TEMPLATE_NAME_LENGTH } from "../conversation/tools/image-template";
import { DEFAULT_LOCALE, type Locale, parseLocale } from "../i18n/locale";
import type { Platform } from "../types";
import { orderLabel } from "./draw";
import {
	IMAGE_ACTION_PREFIX,
	NEW_TEMPLATE_ACTION,
	OPEN_ACTION,
	SUGGEST_PROMPT_ACTION,
	UPLOAD_FIELD,
	UPLOAD_ROLE_FIELD,
} from "./fields";
import { imageWords } from "./messages";
import {
	FORM_ROLES,
	type ImageReference,
	REFERENCE_ROLES,
	type ReferenceRole,
} from "./references";
import type { FormImage, ImageRequestRecord } from "./store";
import type { ImageTemplate } from "./templates";
import {
	IMAGE_ASPECTS,
	IMAGE_USE_NAMES,
	type ImageAspect,
	isImageUse,
} from "./uses";

/** The callback ID of the modal in which the requester fills in an image request. */
export const IMAGE_DETAILS_MODAL = "image_purpose";

/** The callback ID of {@link templateModal}, in which the requester saves an image template. */
export const IMAGE_TEMPLATE_MODAL = "image_template";

/**
 * The ID of the modal's select of image templates, or what it starts with ({@link templateFieldId}); read its value with
 * {@link parseTemplateField}.
 */
export const TEMPLATE_FIELD = "template";

/** The callback ID of {@link templateListModal}, which lists the image templates and picks one to edit or delete. */
export const IMAGE_TEMPLATE_LIST_MODAL = "image_template_list";

/** The ID of the select of {@link templateListModal}; read its value with {@link parseTemplatePick}. */
export const TEMPLATE_PICK_FIELD = "template_pick";

/** The callback ID of {@link templateDeleteModal}, which asks before an image template is deleted. */
export const IMAGE_TEMPLATE_DELETE_MODAL = "image_template_delete";

const NEW_TEMPLATE = "new";
const TEMPLATE_OPERATION_FIELD = "template_operation";
const DELETE_OPERATION = "delete";

/** The ID of the input of the name in {@link templateModal}. */
export const TEMPLATE_NAME_FIELD = "template_name";

/** The ID of the input of the description in {@link templateModal}. */
export const TEMPLATE_DESCRIPTION_FIELD = "template_description";

const TEMPLATE_USE_FIELD = "template_use";
const TEMPLATE_ASPECT_FIELD = "template_aspect";

/** The ID of the modal's input of what to draw. */
export const DESCRIPTION_FIELD = "description";

/** The ID of the modal's select of shapes; read its value with {@link parseAspectField}. */
export const ASPECT_FIELD = "aspect";

const PROMPT_FIELD_PREFIX = "prompt:";
const REFERENCE_FIELD_PREFIX = "reference:";
const UNUSED = "unused";
// Slack rejects a longer label of an input.
const LABEL_MAX_LENGTH = 2000;
const CAPTION_MAX_LENGTH = 100;

// The limit of a Slack text input, which also rejects a longer initial value.
const DESCRIPTION_MAX_LENGTH = 3000;

const AUTO_ASPECT = "auto";

const NO_TEMPLATE = "none";
const TEMPLATE_VALUE_PREFIX = "template:";
// How many options a select takes, with the one for no template among them.
/** Slack refuses a section whose text is longer than this. */
const SLACK_SECTION_TEXT_LIMIT = 3000;

const MAX_TEMPLATE_OPTIONS = { slack: 100, discord: 25 };
// Slack rejects a longer description of an option.
const OPTION_DESCRIPTION_MAX_LENGTH = 75;

/**
 * What an image card's button asks for, carried in the button's value as JSON: `open` the modal to fill
 * in request `requestId`, `choose` drawing it without a template directly,
 * or `retry` drawing it with the details it has.
 */
// No card has a `choose` button any more, but those posted to Discord before it had a modal do.
export type ImageActionPayload =
	| { kind: "open"; requestId: number }
	| { kind: "retry"; requestId: number }
	| { kind: "choose"; requestId: number };

/**
 * Builds the card of an image request, and the card that replaces it as the request moves on.
 *
 * While awaiting its details, the card is only the button 「画像の詳細を入力」 (and the number of reference images, if
 * any), which opens {@link detailsModal}. Once complete, it says the
 * image is being drawn, was posted, or could not be drawn, and unless it was posted offers 「描き直す」, which
 * `ImageRequestStore.retry` takes when the drawing failed or stalled.
 *
 * Button action IDs start with {@link IMAGE_ACTION_PREFIX}; the value is an {@link ImageActionPayload} (read it
 * with {@link parseImageAction}).
 *
 * @param locale The thread's language, which the card's own words are in.
 * @feature generate_image
 */
export function imageRequestCard(
	request: ImageRequestRecord,
	locale: Locale,
): CardElement {
	const words = imageWords(locale);
	if (request.status !== "awaiting_details") {
		const label = orderLabel(request, locale);
		// Card() is typed as the general ChatElement, but what it builds is always a card.
		return Card({
			title: words.card[request.status](label),
			children: [
				// A drawing the Worker died in cannot redraw its card, so the button is there before it is known to be needed.
				...(request.status === "drawn"
					? []
					: [
							Actions([
								Button({
									id: `${IMAGE_ACTION_PREFIX}retry`,
									label: words.card.redraw,
									value: JSON.stringify({
										kind: "retry",
										requestId: request.id,
									}),
								}),
							]),
						]),
			],
		}) as CardElement;
	}
	// Only the requester asked and only they can fill it in, so a title and a prompt would only repeat the button.
	return Card({
		children: [
			...(request.references.length === 0
				? []
				: [CardText(words.referenceCount(request.references.length))]),
			Actions([
				Button({
					id: OPEN_ACTION,
					label: words.card.fillIn,
					style: "primary",
					value: JSON.stringify({ kind: "open", requestId: request.id }),
				}),
			]),
		],
	}) as CardElement;
}

/**
 * Builds the card posted under the image of `request`, once drawn, whose one button, 「同じプロンプトで描き直す」, draws it
 * again from the prompt it was drawn from (`ImageRequestStore.retry`). The thread takes it down once someone posts
 * after it (`ImageRequestStore.closeRedraws`).
 *
 * The button's value is the same `retry` {@link ImageActionPayload} as 「描き直す」's.
 *
 * @param locale The thread's language, which the button's label is in.
 * @feature generate_image
 */
export function redrawCard(
	request: ImageRequestRecord,
	locale: Locale,
): CardElement {
	return Card({
		children: [
			Actions([
				Button({
					id: `${IMAGE_ACTION_PREFIX}retry`,
					label: imageWords(locale).card.redrawSame,
					value: JSON.stringify({ kind: "retry", requestId: request.id }),
				}),
			]),
		],
	}) as CardElement;
}

// A Discord modal takes five components, and three of them are the template, the description and the shape.
const DISCORD_REFERENCE_FIELDS = 2;

/**
 * Returns what {@link detailsModal} has room for on `platform` when `images` images are to be listed: the list of all of
 * them (`list`), and the fields to add files (`upload`).
 */
export function referenceFields(
	platform: Platform,
	images: number,
): { list: boolean; upload: boolean } {
	return platform === "discord"
		? { list: images <= DISCORD_REFERENCE_FIELDS, upload: images === 0 }
		: { list: true, upload: platform === "slack" };
}

/**
 * Builds the modal in which the requester fills in `request`: the image template, what to draw and the shape,
 * each starting as what the thread said, and the shape otherwise as the template's own. Without `templates` there is no
 * select of them. On Slack a button opens {@link templateModal} to save one, and with templates another,
 * 「プロンプトを作る」, has the prompt written from what is entered and the template picked into the request's draft; the
 * modal then shows that prompt, which the requester may change and which is drawn as it is (read it with
 * {@link parsePromptFields}). Its private metadata carries the thread and the request, for the submit handler and the
 * buttons to find them.
 *
 * @param locale The thread's language, which the modal's own words are in.
 * @param references The images listed, each starting in its role, and whether files can be added (`upload`).
 * @param offered The workspace's templates, and the name of the channel's default. `added` is the one just saved from
 *   this modal, which is picked whatever was picked before.
 * @param notice What to say of the writing of the prompt, such as that it is being written, in place of the prompt;
 *   `null` shows the draft's prompt, if any.
 * @feature generate_image
 */
export function detailsModal(
	request: ImageRequestRecord,
	threadId: string,
	locale: Locale,
	references: { images: readonly FormImage[]; upload: boolean } = {
		images: [],
		upload: false,
	},
	offered: {
		templates: readonly ImageTemplate[];
		defaultTemplate: string | null;
		added?: string;
	} = { templates: [], defaultTemplate: null },
	notice: string | null = null,
): ModalElement {
	const words = imageWords(locale);
	const { platform } = request.requestedBy;
	const templated = offered.templates.length > 0;
	const privateMetadata = JSON.stringify({ threadId, requestId: request.id });
	return Modal({
		callbackId: IMAGE_DETAILS_MODAL,
		title: words.modal.title(
			request.use === null ? null : words.uses[request.use],
		),
		submitLabel: words.modal.submit,
		privateMetadata,
		children: [
			...(templated
				? [
						templateSelect(
							offered.added ?? request.template,
							offered,
							platform,
							locale,
						),
					]
				: []),
			// A Discord modal has no buttons, and none can be opened from it.
			...(platform === "slack"
				? [
						TextInput({
							id: NEW_TEMPLATE_ACTION,
							label: words.modal.newTemplate,
							// A press in a modal does not tell its thread.
							initialValue: privateMetadata,
						}),
					]
				: []),
			TextInput({
				id: DESCRIPTION_FIELD,
				label: words.modal.description,
				multiline: true,
				maxLength: DESCRIPTION_MAX_LENGTH,
				placeholder: templated
					? words.modal.descriptionWithTemplate
					: words.modal.descriptionPlaceholder,
				...(request.description === null
					? {}
					: {
							initialValue: request.description.slice(
								0,
								DESCRIPTION_MAX_LENGTH,
							),
						}),
			}),
			...(templated && platform === "slack"
				? suggestFields(request, privateMetadata, notice, locale)
				: []),
			Select({
				id: ASPECT_FIELD,
				label: words.modal.aspect,
				initialOption: request.aspect ?? AUTO_ASPECT,
				options: [
					SelectOption({
						label: templated
							? words.modal.autoAspectWithTemplate
							: words.modal.autoAspect,
						value: AUTO_ASPECT,
					}),
					...IMAGE_ASPECTS.map((aspect) =>
						SelectOption({
							label: words.aspects[aspect],
							value: aspect,
						}),
					),
				],
			}),
			...references.images.map(({ id, name, caption, role }) =>
				Select({
					id: `${REFERENCE_FIELD_PREFIX}${id}`,
					label: words.modal
						.reference(name, caption?.slice(0, CAPTION_MAX_LENGTH) ?? null)
						.slice(0, LABEL_MAX_LENGTH),
					initialOption: role ?? UNUSED,
					options: [
						...roleOptions(
							role === "edit" ? REFERENCE_ROLES : FORM_ROLES,
							locale,
						),
						SelectOption({ label: words.modal.unused, value: UNUSED }),
					],
				}),
			),
			...(references.upload
				? [
						TextInput({
							id: UPLOAD_FIELD,
							label: words.modal.upload,
							placeholder: words.modal.uploadHint,
							optional: true,
						}),
						Select({
							id: UPLOAD_ROLE_FIELD,
							label: words.modal.uploadRole,
							// Slack would otherwise ask for a role even when no file is added.
							optional: true,
							options: roleOptions(FORM_ROLES, locale),
						}),
					]
				: []),
		],
	});
}

/** Builds the button that writes the prompt in {@link detailsModal}, and the prompt of the request's draft or its state. */
function suggestFields(
	request: ImageRequestRecord,
	privateMetadata: string,
	notice: string | null,
	locale: Locale,
): ModalElement["children"] {
	const words = imageWords(locale).suggest;
	const prompt = notice === null ? (request.draft?.prompt ?? null) : null;
	return [
		TextInput({
			id: SUGGEST_PROMPT_ACTION,
			label: prompt === null ? words.button : words.again,
			// A press in a modal does not tell its thread.
			initialValue: privateMetadata,
		}),
		...(notice !== null
			? [CardText(notice)]
			: prompt === null
				? []
				: [
						CardText(words.promptHint, { style: "muted" }),
						...promptParts(prompt).map((part, index) =>
							TextInput({
								id: `${PROMPT_FIELD_PREFIX}${index}`,
								label: index === 0 ? words.prompt : words.promptContinued,
								multiline: true,
								optional: true,
								maxLength: DESCRIPTION_MAX_LENGTH,
								initialValue: part,
							}),
						),
					]),
	];
}

/** Builds the select of templates, with `picked` picked and listed first, so that it is never among those left out. */
function templateSelect(
	picked: string | null,
	offered: {
		templates: readonly ImageTemplate[];
		defaultTemplate: string | null;
		added?: string;
	},
	platform: Platform,
	locale: Locale,
) {
	const words = imageWords(locale).modal;
	const first = offered.templates.filter(({ name }) => name === picked);
	const ordered = [
		...first,
		...offered.templates.filter(({ name }) => name !== picked),
	];
	const listed = ordered.slice(
		0,
		(platform === "discord"
			? MAX_TEMPLATE_OPTIONS.discord
			: MAX_TEMPLATE_OPTIONS.slack) - 1,
	);
	return Select({
		// Slack keeps what was picked in a select whose ID stays, over its initial option.
		id:
			offered.added === undefined
				? TEMPLATE_FIELD
				: `${TEMPLATE_FIELD}:${offered.added}`,
		label: words.template(ordered.length - listed.length),
		initialOption:
			first[0] === undefined
				? NO_TEMPLATE
				: `${TEMPLATE_VALUE_PREFIX}${first[0].name}`,
		options: [
			SelectOption({ label: words.noTemplate, value: NO_TEMPLATE }),
			...listed.map(({ name, description }) =>
				SelectOption({
					label:
						name === offered.defaultTemplate
							? words.defaultTemplate(name)
							: name,
					value: `${TEMPLATE_VALUE_PREFIX}${name}`,
					...(description === null
						? {}
						: {
								description: description
									.replace(/\s+/g, " ")
									.slice(0, OPTION_DESCRIPTION_MAX_LENGTH),
							}),
				}),
			),
		],
	});
}

/** Returns the ID of the select of templates in a submitted {@link detailsModal}; `undefined` when it had none. */
export function templateFieldId(
	values: Readonly<Record<string, string>>,
): string | undefined {
	return Object.keys(values).find(
		(id) => id === TEMPLATE_FIELD || id.startsWith(`${TEMPLATE_FIELD}:`),
	);
}

/**
 * Where {@link templateModal} was opened: from the {@link detailsModal} shown as `viewId`, which is to offer the template
 * once it is saved, or by a slash command in `channelId` (the Chat SDK's ID), whose user is told in `locale` by way of
 * `receipt` (`CommandSupport.receipt`). `editing` is the name of the saved template the modal edits.
 */
export type TemplateModalOrigin =
	| { threadId: string; requestId: number; viewId: string }
	| CommandTemplateOrigin;

/**
 * Where a slash command opened {@link templateListModal}, {@link templateModal} or {@link templateDeleteModal}; see
 * {@link TemplateModalOrigin}. `deleting` is the name of the template {@link templateDeleteModal} deletes.
 */
export interface CommandTemplateOrigin {
	channelId: string;
	locale: Locale;
	receipt: object;
	editing?: string;
	deleting?: string;
}

/**
 * Builds the modal that `/imagen-template` with nothing after it opens on Slack when the workspace has templates: the
 * list of them, `listed` as `listTemplates` writes it, a select of the one to edit or delete or of saving a new one,
 * and a select of editing or deleting it. Submitted, it gives way to {@link templateModal} or
 * {@link templateDeleteModal} for what was picked; read the pick with {@link parseTemplatePick} and
 * {@link parseTemplateDeleting}, and its private metadata with {@link parseTemplateModalMetadata}.
 *
 * @param locale The language the modal's own words are in.
 * @feature image_template
 */
export function templateListModal(
	templates: readonly ImageTemplate[],
	listed: string,
	origin: CommandTemplateOrigin,
	locale: Locale,
): ModalElement {
	const words = imageWords(locale).templateList;
	const create = SelectOption({ label: words.create, value: NEW_TEMPLATE });
	return Modal({
		callbackId: IMAGE_TEMPLATE_LIST_MODAL,
		title: words.title,
		submitLabel: words.submit,
		closeLabel: words.close,
		privateMetadata: JSON.stringify(origin),
		children: [
			CardText(
				listed.length > SLACK_SECTION_TEXT_LIMIT
					? `${listed.slice(0, SLACK_SECTION_TEXT_LIMIT - 1)}…`
					: listed,
			),
			Select({
				id: TEMPLATE_PICK_FIELD,
				label: words.pick,
				initialOption: NEW_TEMPLATE,
				options: [
					create,
					...templates
						.slice(0, MAX_TEMPLATE_OPTIONS.slack - 1)
						.map((template) =>
							SelectOption({
								label: template.name,
								value: `${TEMPLATE_VALUE_PREFIX}${template.name}`,
							}),
						),
				],
			}),
			Select({
				id: TEMPLATE_OPERATION_FIELD,
				label: words.operation,
				initialOption: "edit",
				options: [
					SelectOption({ label: words.edit, value: "edit" }),
					SelectOption({ label: words.delete, value: DELETE_OPERATION }),
				],
			}),
		],
	});
}

/** Reads the pick of a submitted {@link templateListModal}: the name of the template picked, or `null` for a new one. */
export function parseTemplatePick(
	values: Readonly<Record<string, string>>,
): string | null {
	return parseTemplateField(values[TEMPLATE_PICK_FIELD]);
}

/** Tells whether a submitted {@link templateListModal} asks to delete the template picked rather than edit it. */
export function parseTemplateDeleting(
	values: Readonly<Record<string, string>>,
): boolean {
	return values[TEMPLATE_OPERATION_FIELD] === DELETE_OPERATION;
}

/**
 * Builds the modal that asks before the image template `template` is deleted, which {@link templateListModal} gives way
 * to when deleting is picked there; submitted, the template is deleted. Read its private metadata, whose `deleting` is
 * the template's name, with {@link parseTemplateModalMetadata}.
 *
 * @param summary What the template fixes, as `templateSummary` writes it.
 * @param locale The language the modal's own words are in.
 * @feature image_template
 */
export function templateDeleteModal(
	template: ImageTemplate,
	summary: string,
	origin: CommandTemplateOrigin,
	locale: Locale,
): ModalElement {
	const words = imageWords(locale).deleteTemplate;
	return Modal({
		callbackId: IMAGE_TEMPLATE_DELETE_MODAL,
		title: words.title,
		submitLabel: words.submit,
		closeLabel: words.close,
		privateMetadata: JSON.stringify({ ...origin, deleting: template.name }),
		children: [CardText(words.confirm(template.name, summary))],
	});
}

/** Tells whether {@link templateModal} can show the whole description of `template` to edit. */
export function fitsTemplateModal(template: ImageTemplate): boolean {
	return (template.description?.length ?? 0) <= DESCRIPTION_MAX_LENGTH;
}

/**
 * Builds the modal that saves an image template for the whole workspace: its name, its description, and the use and
 * shape, which may be left open. On Slack the button 「テンプレートを登録」 of {@link detailsModal} opens it on top of that
 * modal, and `/imagen-template` with nothing after it opens it on its own or by way of {@link templateListModal}. Read
 * what was submitted with {@link parseTemplateForm}, and its private metadata with {@link parseTemplateModalMetadata}.
 *
 * @param locale The language the modal's own words are in.
 * @param editing The saved template to edit, whose contents the modal starts with and whose name it keeps; only from a
 *   slash command, and only one that {@link fitsTemplateModal}.
 * @feature image_template
 */
export function templateModal(
	origin: TemplateModalOrigin,
	locale: Locale,
	editing?: ImageTemplate,
): ModalElement {
	const { newTemplate: words, uses, aspects } = imageWords(locale);
	const open = SelectOption({ label: words.open, value: UNUSED });
	return Modal({
		callbackId: IMAGE_TEMPLATE_MODAL,
		title: editing === undefined ? words.title : words.editTitle,
		submitLabel: editing === undefined ? words.submit : words.editSubmit,
		closeLabel: "viewId" in origin ? words.back : words.close,
		privateMetadata: JSON.stringify(
			editing === undefined ? origin : { ...origin, editing: editing.name },
		),
		children: [
			// A template is renamed by deleting and saving it again, as the defaults of channels refer to it by name.
			editing === undefined
				? TextInput({
						id: TEMPLATE_NAME_FIELD,
						label: words.name,
						placeholder: words.namePlaceholder,
						maxLength: MAX_TEMPLATE_NAME_LENGTH,
					})
				: CardText(`${words.name}: **${editing.name}**`),
			TextInput({
				id: TEMPLATE_DESCRIPTION_FIELD,
				label: words.description,
				placeholder: words.descriptionPlaceholder,
				multiline: true,
				maxLength: DESCRIPTION_MAX_LENGTH,
				...(editing?.description == null
					? {}
					: { initialValue: editing.description }),
			}),
			Select({
				id: TEMPLATE_USE_FIELD,
				label: words.use,
				initialOption: editing?.use ?? UNUSED,
				options: [
					open,
					...IMAGE_USE_NAMES.map((use) =>
						SelectOption({ label: uses[use], value: use }),
					),
				],
			}),
			Select({
				id: TEMPLATE_ASPECT_FIELD,
				label: words.aspect,
				initialOption: editing?.aspect ?? UNUSED,
				options: [
					open,
					...IMAGE_ASPECTS.map((aspect) =>
						SelectOption({ label: aspects[aspect], value: aspect }),
					),
				],
			}),
		],
	});
}

/** Reads the template of a submitted {@link templateModal}, its name and description as they were typed. */
export function parseTemplateForm(
	values: Readonly<Record<string, string>>,
): ImageTemplate & { description: string } {
	const use = values[TEMPLATE_USE_FIELD] ?? "";
	return {
		name: values[TEMPLATE_NAME_FIELD] ?? "",
		description: values[TEMPLATE_DESCRIPTION_FIELD] ?? "",
		use: isImageUse(use) ? use : null,
		aspect:
			IMAGE_ASPECTS.find((each) => each === values[TEMPLATE_ASPECT_FIELD]) ??
			null,
	};
}

/**
 * Reads the private metadata of {@link templateModal}.
 *
 * @returns `null` if it does not parse.
 */
export function parseTemplateModalMetadata(
	metadata: string | undefined,
): TemplateModalOrigin | null {
	const parsed = metadata === undefined ? null : parseJson(metadata);
	if (parsed === null) {
		return null;
	}
	const { channelId, receipt, viewId, editing, deleting } = parsed;
	if (typeof channelId === "string") {
		return typeof receipt === "object" && receipt !== null
			? {
					channelId,
					locale: parseLocale(parsed.locale) ?? DEFAULT_LOCALE,
					receipt,
					...(typeof editing === "string" ? { editing } : {}),
					...(typeof deleting === "string" ? { deleting } : {}),
				}
			: null;
	}
	const form = parseDetailsModalMetadata(metadata);
	return form === null || typeof viewId !== "string"
		? null
		: { ...form, viewId };
}

/** Reads the value of {@link TEMPLATE_FIELD} in a submitted {@link detailsModal}: a template's name, or `null`. */
export function parseTemplateField(value: string | undefined): string | null {
	return value?.startsWith(TEMPLATE_VALUE_PREFIX)
		? value.slice(TEMPLATE_VALUE_PREFIX.length)
		: null;
}

function roleOptions(roles: readonly ReferenceRole[], locale: Locale) {
	const words = imageWords(locale).modal.roles;
	return roles.map((role) => SelectOption({ label: words[role], value: role }));
}

/** Reads a role picked in a submitted {@link detailsModal}; `null` when the value is none. */
export function parseRole(value: string | undefined): ReferenceRole | null {
	return REFERENCE_ROLES.find((role) => role === value) ?? null;
}

/**
 * Reads the references picked of the images a submitted {@link detailsModal} listed.
 *
 * @returns Those used, in the order listed; `undefined` when it listed none.
 */
export function parseReferenceFields(
	values: Readonly<Record<string, string>>,
): ImageReference[] | undefined {
	const fields = Object.entries(values).filter(([id]) =>
		id.startsWith(REFERENCE_FIELD_PREFIX),
	);
	return fields.length === 0
		? undefined
		: fields.flatMap(([id, value]) => {
				const role = parseRole(value);
				return role === null
					? []
					: [{ image: Number(id.slice(REFERENCE_FIELD_PREFIX.length)), role }];
			});
}

/**
 * Reads the value of {@link ASPECT_FIELD} in a submitted {@link detailsModal}.
 *
 * @returns The shape picked, or `null` for the template's own; `undefined` when the value is neither.
 */
export function parseAspectField(
	value: string,
): ImageAspect | null | undefined {
	return value === AUTO_ASPECT
		? null
		: IMAGE_ASPECTS.find((aspect) => aspect === value);
}

/**
 * Reads the payload of an image card's button.
 *
 * @returns `null` if the action is not an image card's button or its value does not parse.
 */
export function parseImageAction(
	actionId: string,
	value: string | undefined,
): ImageActionPayload | null {
	if (!actionId.startsWith(IMAGE_ACTION_PREFIX) || value === undefined) {
		return null;
	}
	const parsed = parseJson(value);
	if (parsed === null || typeof parsed.requestId !== "number") {
		return null;
	}
	if (
		parsed.kind === "open" ||
		parsed.kind === "retry" ||
		parsed.kind === "choose"
	) {
		return { kind: parsed.kind, requestId: parsed.requestId };
	}
	return null;
}

/** Splits `prompt` at line breaks, or else spaces, into what an input each takes. */
function promptParts(prompt: string): string[] {
	const parts: string[] = [];
	let rest = prompt;
	while (rest.length > DESCRIPTION_MAX_LENGTH) {
		const head = rest.slice(0, DESCRIPTION_MAX_LENGTH);
		const at = Math.max(head.lastIndexOf("\n"), 0) || head.lastIndexOf(" ");
		const end = at > 0 ? at : DESCRIPTION_MAX_LENGTH;
		parts.push(rest.slice(0, end));
		rest = rest.slice(at > 0 ? end + 1 : end);
	}
	return [...parts, rest];
}

/** Reads the prompt of a submitted {@link detailsModal}; `null` when it showed none. */
export function parsePromptFields(
	values: Readonly<Record<string, string>>,
): string | null {
	const parts = Object.entries(values)
		.filter(([id]) => id.startsWith(PROMPT_FIELD_PREFIX))
		.sort(
			([a], [b]) =>
				Number(a.slice(PROMPT_FIELD_PREFIX.length)) -
				Number(b.slice(PROMPT_FIELD_PREFIX.length)),
		)
		.map(([, value]) => value);
	return parts.length === 0 ? null : parts.join("\n").trim();
}

/**
 * Reads the private metadata of {@link detailsModal}.
 *
 * @returns `null` if it does not parse.
 */
export function parseDetailsModalMetadata(
	metadata: string | undefined,
): { threadId: string; requestId: number } | null {
	const parsed = metadata === undefined ? null : parseJson(metadata);
	if (
		parsed === null ||
		typeof parsed.threadId !== "string" ||
		typeof parsed.requestId !== "number"
	) {
		return null;
	}
	return { threadId: parsed.threadId, requestId: parsed.requestId };
}

function parseJson(value: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(value);
		return typeof parsed === "object" && parsed !== null
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}
