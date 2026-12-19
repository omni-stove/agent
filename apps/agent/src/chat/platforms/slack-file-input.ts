import { SlackAdapter, type SlackAdapterConfig } from "@chat-adapter/slack";
import { ConsoleLogger } from "chat";
import { MAX_REFERENCES } from "../../images/references";
import { silenceBroadcasts } from "./slack-mentions";
import { withMultiSelects } from "./slack-multi-select";

/** A Slack block as far as {@link withFileInputs} reads it. */
interface ViewBlock {
	type: string;
	block_id?: string;
	element?: object;
}

/** The Slack block of a row of buttons, as {@link withButtons} builds it. */
interface ActionsBlock {
	type: "actions";
	block_id: string;
	elements: {
		type: "button";
		action_id: string;
		text: { type: "plain_text"; text: string };
		value: string;
	}[];
}

/**
 * Replaces each text input of `blocks` whose ID is in `fieldIds` with a file input of the same ID, label and
 * optionality for images, its placeholder becoming the hint. Other blocks are returned as they are.
 */
export function withFileInputs<Block extends ViewBlock>(
	blocks: readonly Block[],
	fieldIds: readonly string[],
): Block[] {
	return blocks.map((block) => {
		if (block.block_id === undefined || !fieldIds.includes(block.block_id)) {
			return block;
		}
		const hint = (block.element as { placeholder?: unknown } | undefined)
			?.placeholder;
		return {
			...block,
			...(hint === undefined ? {} : { hint }),
			element: {
				type: "file_input",
				action_id: block.block_id,
				// Slack's list of extensions has no webp, so the types are checked on submit alone.
				max_files: MAX_REFERENCES,
			},
		};
	});
}

/**
 * Replaces each text input of `blocks` whose ID is in `actionIds` with a button of that action ID, its label and its
 * initial value becoming the button's. Other blocks are returned as they are.
 */
export function withButtons<Block extends ViewBlock>(
	blocks: readonly Block[],
	actionIds: readonly string[],
): (Block | ActionsBlock)[] {
	return blocks.map((block) => {
		if (block.block_id === undefined || !actionIds.includes(block.block_id)) {
			return block;
		}
		const { label, element } = block as {
			label?: { text: string };
			element?: { initial_value?: string };
		};
		return {
			type: "actions",
			block_id: block.block_id,
			elements: [
				{
					type: "button",
					action_id: block.block_id,
					text: { type: "plain_text", text: label?.text ?? "" },
					value: element?.initial_value ?? "",
				},
			],
		};
	});
}

/**
 * Thrown by {@link FileInputSlackAdapter.openModal} when the modal opened, but without its file inputs; `cause` is why.
 */
export class FileInputError extends Error {
	override readonly name = "FileInputError";
}

/** What {@link FileInputSlackAdapter} calls the Web API with, as far as it uses it. */
type OpenOptions = Parameters<SlackAdapter["_client"]["views"]["open"]>[0];

type UpdateOptions = Parameters<SlackAdapter["_client"]["views"]["update"]>[0];

/**
 * The Chat SDK's Slack adapter, whose modals show the text inputs of some IDs as file inputs or buttons, and the selects
 * of some IDs as selects of many ({@link withMultiSelects}). The modal opens without the file inputs, and is then updated
 * to have them. {@link pushModal} opens a modal on top of another. A modal updated with {@link updateModal} keeps its
 * private metadata. The text of a message of text (a string, `markdown` or `raw`) notifies no channel or user group
 * ({@link silenceBroadcasts}).
 */
// The SDK's modals have no file input, button or select of many, and their conversion to blocks is not exported, so
// the view is changed on its way out. A refused view can use up the trigger ID, so what Slack may refuse is not in the
// view it opens.
export class FileInputSlackAdapter extends SlackAdapter {
	/** The private metadata of the views being updated, by view ID. */
	readonly #updating = new Map<string, string>();
	/** The trigger IDs whose modal goes on top of the one they were pressed in. */
	readonly #pushing = new Set<string>();

	/**
	 * @param fields `files` are the IDs of the text inputs shown as file inputs (see {@link withFileInputs}), and `with`
	 *   those of the inputs shown only together with them. `multiple` are the IDs of the selects shown as selects of
	 *   many; read what was chosen in them with `slackModalSelections`. `buttons` are those of the text inputs shown as
	 *   buttons (see {@link withButtons}).
	 */
	constructor(
		config: SlackAdapterConfig,
		fields: {
			files: readonly string[];
			with: readonly string[];
			multiple?: readonly string[];
			buttons?: readonly string[];
		},
	) {
		super({ ...config, logger: new ConsoleLogger("info").child("slack") });
		const client = this._client;
		// A trigger ID is good for one call, so a retry would only replace the first failure with exchanged_trigger_id.
		const once: typeof client = Object.create(client, {
			retryConfig: { value: { retries: 0 } },
		});
		const later = [...fields.files, ...fields.with];
		const multiple = fields.multiple ?? [];
		const update = client.views.update.bind(client.views);
		const shown = (blocks: OpenOptions["view"]["blocks"]) =>
			withButtons(
				withMultiSelects(withFileInputs(blocks, fields.files), multiple),
				fields.buttons ?? [],
			) as typeof blocks;
		Object.assign(client.views, {
			update: (options: UpdateOptions) => {
				const metadata = this.#updating.get(
					"view_id" in options ? String(options.view_id) : "",
				);
				return update({
					...options,
					view: {
						...options.view,
						blocks: shown(options.view.blocks),
						...(metadata === undefined ? {} : { private_metadata: metadata }),
					},
				});
			},
			open: async (options: OpenOptions) => {
				const { view } = options;
				const blocks = view.blocks.filter(
					({ block_id }) => block_id === undefined || !later.includes(block_id),
				);
				const pushed =
					"trigger_id" in options &&
					this.#pushing.has(String(options.trigger_id));
				const opened = (await once.apiCall(
					pushed ? "views.push" : "views.open",
					{ ...options, view: { ...view, blocks: shown(blocks) } },
				)) as Awaited<ReturnType<typeof client.views.open>>;
				const viewId = opened.view?.id;
				if (blocks.length < view.blocks.length && viewId !== undefined) {
					try {
						await once.apiCall("views.update", {
							token: options.token,
							view_id: viewId,
							view: {
								...view,
								blocks: shown(view.blocks),
							},
						});
					} catch (cause) {
						throw new FileInputError("the file inputs could not be shown", {
							cause,
						});
					}
				}
				return opened;
			},
		});
	}

	/**
	 * Opens `modal` on top of the one in which the button of `triggerId` was pressed, as {@link openModal} opens one on
	 * its own. Submitting or closing it shows the one below again.
	 */
	async pushModal(
		triggerId: string,
		modal: Parameters<SlackAdapter["openModal"]>[1],
	): ReturnType<SlackAdapter["openModal"]> {
		this.#pushing.add(triggerId);
		try {
			return await this.openModal(triggerId, modal);
		} finally {
			this.#pushing.delete(triggerId);
		}
	}

	// The SDK leaves the private metadata out of an update, and the submit would then not tell its thread.
	override async updateModal(
		viewId: string,
		modal: Parameters<SlackAdapter["updateModal"]>[1],
	): ReturnType<SlackAdapter["updateModal"]> {
		if (modal.privateMetadata !== undefined) {
			// The form the SDK reads metadata in.
			this.#updating.set(viewId, JSON.stringify({ m: modal.privateMetadata }));
		}
		try {
			return await super.updateModal(viewId, modal);
		} finally {
			this.#updating.delete(viewId);
		}
	}

	override postMessage(
		threadId: string,
		message: SlackMessage,
	): ReturnType<SlackAdapter["postMessage"]> {
		return super.postMessage(threadId, silenced(message));
	}
}

type SlackMessage = Parameters<SlackAdapter["postMessage"]>[1];

/** Returns `message` with {@link silenceBroadcasts} applied to its text, when it is a message of text. */
function silenced(message: SlackMessage): SlackMessage {
	if (typeof message === "string") {
		return silenceBroadcasts(message);
	}
	const { markdown, raw } = message as { markdown?: unknown; raw?: unknown };
	if (typeof markdown === "string") {
		return {
			...message,
			markdown: silenceBroadcasts(markdown),
		} as SlackMessage;
	}
	if (typeof raw === "string") {
		return { ...message, raw: silenceBroadcasts(raw) } as SlackMessage;
	}
	return message;
}
