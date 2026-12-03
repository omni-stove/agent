import { SlackAdapter, type SlackAdapterConfig } from "@chat-adapter/slack";
import { ConsoleLogger } from "chat";
import { MAX_REFERENCES } from "../../images/references";

/** A Slack block as far as {@link withFileInputs} reads it. */
interface ViewBlock {
	type: string;
	block_id?: string;
	element?: object;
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

/** The Chat SDK's Slack adapter, whose modals show the text inputs of some IDs as file inputs. */
// The SDK's modals have no file input and their conversion to blocks is not exported, so the view is changed on its way out.
export class FileInputSlackAdapter extends SlackAdapter {
	/** @param fieldIds The IDs of the text inputs shown as file inputs; see {@link withFileInputs}. */
	constructor(config: SlackAdapterConfig, fieldIds: readonly string[]) {
		super({ ...config, logger: new ConsoleLogger("info").child("slack") });
		const views = this._client.views;
		const open = views.open;
		Object.assign(views, {
			open: (options: Parameters<typeof open>[0]) =>
				open({
					...options,
					view: {
						...options.view,
						blocks: withFileInputs(options.view.blocks, fieldIds),
					},
				}),
		});
	}
}
