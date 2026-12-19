import {
	DiscordAdapter,
	type DiscordAdapterConfig,
} from "@chat-adapter/discord";
import type { ModalElement, ModalResponse, WebhookOptions } from "chat";
import { MAX_REFERENCES } from "../../images/references";
import type { ThreadFile } from "../../types";
import { GATEWAY_TOKEN_HEADER } from "../discord-signature";
import { type DiscordUpload, postDiscordText } from "./discord-post";

const MESSAGE_COMPONENT = 3;
const MODAL_SUBMIT = 5;

const CHANNEL_MESSAGE = 4;
const DEFERRED_UPDATE = 6;
const MODAL = 9;

const STRING_SELECT = 3;
const TEXT_INPUT = 4;
const LABEL = 18;
const FILE_UPLOAD = 19;

const EPHEMERAL = 64;

// Discord drops an interaction not answered within 3 seconds.
const DEADLINE_MS = 2500;
// As long as the Chat SDK keeps a modal's context.
const METADATA_TTL_MS = 24 * 60 * 60 * 1000;

/** The most components a Discord modal takes. */
export const MAX_MODAL_COMPONENTS = 5;
const MAX_TITLE = 45;
const MAX_LABEL = 45;
const MAX_HINT = 100;
const MAX_OPTION = 100;
const MAX_MESSAGE = 2000;

/** A component of a submitted modal, as far as it is read here. */
interface SubmittedLabel {
	type: number;
	component?: {
		type: number;
		custom_id: string;
		value?: string;
		values?: string[];
	};
}

/** A Discord interaction, as far as it is read here. */
interface Interaction {
	type: number;
	token: string;
	user?: InteractionUser;
	member?: { user?: InteractionUser };
	data?: {
		custom_id?: string;
		components?: SubmittedLabel[];
		resolved?: {
			attachments?: Record<
				string,
				{ filename: string; content_type?: string; size?: number; url: string }
			>;
		};
	};
}

interface InteractionUser {
	id: string;
	username: string;
	global_name?: string | null;
	bot?: boolean;
}

/**
 * Converts `modal` to the data of Discord's modal response, whose `custom_id` carries `contextId` and the callback ID.
 * The text inputs of the IDs in `fileFields` become file inputs for images. Labels and hints too long are cut.
 *
 * @throws If the modal has more than {@link MAX_MODAL_COMPONENTS} children, or one that is neither a text input nor a
 *   select.
 */
export function discordModal(
	modal: ModalElement,
	contextId: string,
	fileFields: readonly string[],
) {
	if (modal.children.length > MAX_MODAL_COMPONENTS) {
		throw new Error(
			`a Discord modal takes ${MAX_MODAL_COMPONENTS} components, not ${modal.children.length}`,
		);
	}
	return {
		custom_id: `${contextId}\n${modal.callbackId}`,
		title: modal.title.slice(0, MAX_TITLE),
		components: modal.children.map((child) => {
			if (child.type !== "text_input" && child.type !== "select") {
				throw new Error(`a Discord modal cannot show a ${child.type}`);
			}
			const label = { type: LABEL, label: child.label.slice(0, MAX_LABEL) };
			const hint = child.placeholder?.slice(0, MAX_HINT);
			const required = child.optional !== true;
			if (child.type === "select") {
				return {
					...label,
					component: {
						type: STRING_SELECT,
						custom_id: child.id,
						required,
						min_values: required ? 1 : 0,
						max_values: 1,
						...(hint ? { placeholder: hint } : {}),
						options: child.options.map(({ label: text, value }) => ({
							label: text.slice(0, MAX_OPTION),
							value,
							...(value === child.initialOption ? { default: true } : {}),
						})),
					},
				};
			}
			if (fileFields.includes(child.id)) {
				return {
					...label,
					...(hint ? { description: hint } : {}),
					component: {
						type: FILE_UPLOAD,
						custom_id: child.id,
						required,
						min_values: required ? 1 : 0,
						max_values: MAX_REFERENCES,
					},
				};
			}
			return {
				...label,
				component: {
					type: TEXT_INPUT,
					custom_id: child.id,
					style: child.multiline ? 2 : 1,
					required,
					...(child.maxLength === undefined
						? {}
						: { max_length: child.maxLength }),
					...(hint ? { placeholder: hint } : {}),
					...(child.initialValue ? { value: child.initialValue } : {}),
				},
			};
		}),
	};
}

/**
 * Returns the files picked in the file input `fieldId` of a submitted modal, whose interaction is `raw`; empty when
 * there are none.
 */
export function discordModalFiles(raw: unknown, fieldId: string): ThreadFile[] {
	const data = (raw as Interaction | undefined)?.data;
	const field = data?.components?.find(
		({ component }) =>
			component?.type === FILE_UPLOAD && component.custom_id === fieldId,
	);
	return (field?.component?.values ?? []).flatMap((id): ThreadFile[] => {
		const file = data?.resolved?.attachments?.[id];
		return file === undefined
			? []
			: [
					{
						name: file.filename,
						mimeType: file.content_type?.split(";")[0]?.trim() || null,
						size: file.size ?? null,
						url: file.url,
					},
				];
	});
}

/** Thrown to the handler that opens a modal once its interaction was answered; `code` says why to the user. */
class ModalTimeoutError extends Error {
	override readonly name = "ModalTimeoutError";
	readonly code = "timeout";
}

/**
 * The Chat SDK's Discord adapter, whose buttons of some action IDs can open a modal (`event.openModal`), and which
 * passes submitted modals to `onModalSubmit`. An error a submit handler returns is shown to the submitter alone, as
 * Discord closes the modal in any case.
 *
 * A message of text (a string, `markdown` or `raw`) is posted by {@link postDiscordText}: split into messages Discord
 * takes, with only users' mentions notifying. Cards go to the SDK's adapter.
 */
// The SDK's adapter has no modals (https://github.com/vercel/chat/pull/1211), and answers a button before its handler
// runs; Discord takes a modal only as that answer. It also cuts text at Discord's limit and lets any mention notify.
export class ModalDiscordAdapter extends DiscordAdapter {
	readonly #fields: { actions: readonly string[]; files: readonly string[] };
	readonly #botToken: string;

	/**
	 * @param fields `actions` are the action IDs of the buttons that open modals, and `files` the IDs of the text inputs
	 *   shown as file inputs.
	 */
	constructor(
		config: DiscordAdapterConfig,
		fields: { actions: readonly string[]; files: readonly string[] },
	) {
		super(config);
		this.#fields = fields;
		this.#botToken = typeof config.botToken === "string" ? config.botToken : "";
	}

	override async postMessage(
		threadId: string,
		message: Parameters<DiscordAdapter["postMessage"]>[1],
	): ReturnType<DiscordAdapter["postMessage"]> {
		const text = textOf(message);
		if (text === null) {
			return super.postMessage(threadId, message);
		}
		const files = (message as { files?: readonly DiscordUpload[] }).files ?? [];
		return postDiscordText(this.#botToken, threadId, text, files);
	}

	/**
	 * Starts the thread `threadId`, as `ChatPlatform.postThreadId` gives it, from the post it names.
	 * A thread already started is left as it is.
	 *
	 * @throws If Discord refuses.
	 */
	async startThread(threadId: string): Promise<void> {
		const { channelId, threadId: postId } = this.decodeThreadId(threadId);
		if (postId === undefined) {
			throw new Error(`${threadId} names no post to start a thread from`);
		}
		await this.createDiscordThread(channelId, postId);
	}

	override async handleWebhook(
		request: Request,
		options?: WebhookOptions,
	): Promise<Response> {
		const deadline = Date.now() + DEADLINE_MS;
		if (request.headers.has(GATEWAY_TOKEN_HEADER)) {
			return super.handleWebhook(request, options);
		}
		const bytes = new Uint8Array(await request.clone().arrayBuffer());
		const interaction = parseInteraction(bytes);
		const [action] = interaction?.data?.custom_id?.split("\n") ?? [];
		const opens =
			interaction?.type === MESSAGE_COMPONENT &&
			action !== undefined &&
			this.#fields.actions.includes(action);
		if (interaction === null || !(opens || interaction.type === MODAL_SUBMIT)) {
			return super.handleWebhook(request, options);
		}
		const verified = await this.verifySignature(
			bytes,
			request.headers.get("X-Signature-Ed25519"),
			request.headers.get("X-Signature-Timestamp"),
		);
		if (!verified) {
			return new Response("Invalid signature", { status: 401 });
		}
		await this.resolveApplicationId();
		return opens
			? this.#press(interaction, deadline, options)
			: this.#submit(interaction, deadline, options);
	}

	/** Answers a button with the modal its handler opens, or with nothing when it opens none in time. */
	async #press(
		interaction: Interaction,
		deadline: number,
		options: WebhookOptions | undefined,
	): Promise<Response> {
		let answered = false;
		const response = await new Promise<object>((resolve) => {
			const answer = (value: object) => {
				answered = true;
				clearTimeout(timer);
				resolve(value);
			};
			const timer = setTimeout(
				() => answer({ type: DEFERRED_UPDATE }),
				Math.max(0, deadline - Date.now()),
			);
			const refuseLate = () => {
				if (answered) {
					throw new ModalTimeoutError("the interaction was already answered");
				}
			};
			let task: Promise<unknown> = Promise.resolve();
			this.handleComponentInteraction(
				interaction as unknown as Parameters<
					DiscordAdapter["handleComponentInteraction"]
				>[0],
				{
					...options,
					waitUntil: (handled) => {
						task = handled;
						options?.waitUntil?.(handled);
					},
					onOpenModal: async (modal, contextId) => {
						refuseLate();
						const data = discordModal(modal, contextId, this.#fields.files);
						if (modal.privateMetadata !== undefined) {
							// A custom_id has no room for it: 100 characters.
							await this.chat
								?.getState()
								.set(
									metadataKey(contextId),
									modal.privateMetadata,
									METADATA_TTL_MS,
								);
							refuseLate();
						}
						answer({ type: MODAL, data });
						return { viewId: contextId };
					},
				},
			);
			const finish = () => {
				if (!answered) {
					answer({ type: DEFERRED_UPDATE });
				}
			};
			task.then(finish, finish);
		});
		return Response.json(response);
	}

	/** Passes a submitted modal on, and answers with the errors returned; those later than Discord waits follow it. */
	async #submit(
		interaction: Interaction,
		deadline: number,
		options: WebhookOptions | undefined,
	): Promise<Response> {
		let late = false;
		const submitted = this.#process(interaction, options).catch(
			(error: unknown) => {
				console.error("a submitted Discord modal failed", error);
				return undefined;
			},
		);
		options?.waitUntil?.(
			submitted.then(async (result) => {
				if (late && result?.action === "errors") {
					await this.discordInteractionFetch(
						`/webhooks/${this.applicationId}/${interaction.token}`,
						"POST",
						errorMessage(result.errors),
					).catch((error: unknown) => {
						console.error("telling a Discord modal's errors failed", error);
					});
				}
			}),
		);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const result = await Promise.race([
			submitted,
			new Promise<undefined>((resolve) => {
				timer = setTimeout(
					() => {
						late = true;
						resolve(undefined);
					},
					Math.max(0, deadline - Date.now()),
				);
			}),
		]);
		clearTimeout(timer);
		return Response.json(
			result?.action === "errors"
				? { type: CHANNEL_MESSAGE, data: errorMessage(result.errors) }
				: { type: DEFERRED_UPDATE },
		);
	}

	async #process(
		interaction: Interaction,
		options: WebhookOptions | undefined,
	): Promise<ModalResponse | undefined> {
		const user = interaction.member?.user ?? interaction.user;
		const [contextId, callbackId] =
			interaction.data?.custom_id?.split("\n") ?? [];
		if (
			this.chat === null ||
			user === undefined ||
			contextId === undefined ||
			callbackId === undefined
		) {
			console.warn("a Discord modal of no known form was submitted; ignored");
			return undefined;
		}
		const privateMetadata = await this.chat
			.getState()
			.get<string>(metadataKey(contextId));
		return this.chat.processModalSubmit(
			{
				adapter: this,
				callbackId,
				...(privateMetadata === null ? {} : { privateMetadata }),
				raw: interaction,
				user: {
					userId: user.id,
					userName: user.username,
					fullName: user.global_name || user.username,
					isBot: user.bot ?? false,
					isMe: false,
				},
				values: modalValues(interaction.data?.components ?? []),
				viewId: contextId,
			},
			contextId,
			options,
		);
	}
}

/** Returns the text of `message` when it is a message of text alone (a string, `markdown` or `raw`), else `null`. */
function textOf(message: unknown): string | null {
	if (typeof message === "string") {
		return message;
	}
	const { markdown, raw } = (message ?? {}) as {
		markdown?: unknown;
		raw?: unknown;
	};
	if (typeof markdown === "string") {
		return markdown;
	}
	return typeof raw === "string" ? raw : null;
}

function parseInteraction(bytes: Uint8Array): Interaction | null {
	try {
		return JSON.parse(new TextDecoder().decode(bytes)) as Interaction | null;
	} catch {
		return null;
	}
}

function metadataKey(contextId: string): string {
	return `discord:modal-metadata:${contextId}`;
}

function modalValues(labels: readonly SubmittedLabel[]) {
	const values: Record<string, string> = {};
	for (const { component } of labels) {
		if (component?.type === TEXT_INPUT) {
			values[component.custom_id] = component.value ?? "";
		} else if (component?.type === STRING_SELECT) {
			values[component.custom_id] = component.values?.[0] ?? "";
		}
	}
	return values;
}

function errorMessage(errors: Record<string, string>) {
	return {
		content: Object.values(errors).join("\n").slice(0, MAX_MESSAGE),
		flags: EPHEMERAL,
		allowed_mentions: { parse: [] },
	};
}
