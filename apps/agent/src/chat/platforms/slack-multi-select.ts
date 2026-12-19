/** A Slack block as far as {@link withMultiSelects} reads it. */
interface ViewBlock {
	type: string;
	block_id?: string;
	element?: object;
}

interface SlackOption {
	text: object;
	value: string;
}

// Never sent to Slack: the values of the selects it is used on are the agent's own, which never start with it.
const PICKED = "picked:";

/**
 * Returns `value` as the value of an option of a select that {@link withMultiSelects} turns into a select of many, to
 * have the option chosen when the modal opens. The Chat SDK's select takes one chosen option alone.
 */
export function pickedOption(value: string): string {
	return `${PICKED}${value}`;
}

/** Returns `value` without the mark of {@link pickedOption}. */
export function unpickedOption(value: string): string {
	return value.startsWith(PICKED) ? value.slice(PICKED.length) : value;
}

/**
 * Replaces each select of `blocks` whose ID is in `fieldIds` with a select of many (`multi_static_select`) of the same
 * ID, label, options and optionality, its options marked with {@link pickedOption} chosen when it opens. Other blocks
 * are returned as they are.
 */
export function withMultiSelects<Block extends ViewBlock>(
	blocks: readonly Block[],
	fieldIds: readonly string[],
): Block[] {
	return blocks.map((block) => {
		const element = block.element as
			| { type?: unknown; options?: unknown; initial_option?: unknown }
			| undefined;
		if (
			block.block_id === undefined ||
			!fieldIds.includes(block.block_id) ||
			element?.type !== "static_select" ||
			!Array.isArray(element.options)
		) {
			return block;
		}
		const { initial_option: _single, ...rest } = element;
		const marked = element.options as SlackOption[];
		const options = marked.map((option) => ({
			...option,
			value: unpickedOption(option.value),
		}));
		const picked = options.filter((_, index) =>
			marked[index].value.startsWith(PICKED),
		);
		return {
			...block,
			element: {
				...rest,
				type: "multi_static_select",
				options,
				...(picked.length === 0 ? {} : { initial_options: picked }),
			},
		};
	});
}

/** The part of a Slack `view_submission` payload that a select of many's options are in. */
interface SlackViewSubmission {
	view?: {
		state?: {
			values?: Record<
				string,
				Record<string, { selected_options?: { value?: unknown }[] }>
			>;
		};
	};
}

/**
 * Returns the values of the options chosen in the select of many `fieldId` (see {@link withMultiSelects}) of a
 * submitted Slack modal whose raw payload is `raw`, in the order Slack lists them; `null` when the payload has no
 * such select. The Chat SDK's values of the submit hold one value per input, so the choices are read from the payload.
 */
export function slackModalSelections(
	raw: unknown,
	fieldId: string,
): string[] | null {
	const block = (raw as SlackViewSubmission | undefined)?.view?.state?.values?.[
		fieldId
	];
	// The block's ID is the field's, and the action's is not ours to choose but the SDK's.
	const selected = Object.values(block ?? {}).find(({ selected_options }) =>
		Array.isArray(selected_options),
	)?.selected_options;
	if (selected === undefined) {
		return null;
	}
	return selected.flatMap(({ value }) =>
		typeof value === "string" ? [unpickedOption(value)] : [],
	);
}
