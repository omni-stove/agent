import type { ConversationTool } from "../../types";

/** The name of the tool built by {@link staySilentTool}. */
export const STAY_SILENT_TOOL = "stay_silent";

/** The input of `stay_silent`, as the model sends it. */
export interface StaySilentInput {
	/** Why there is nothing to tell; kept in the tool call's record for the logs, never posted. */
	reason?: string;
}

/** What `stay_silent` returns to the model. */
export interface StaySilentOutput {
	silent: true;
}

/**
 * Builds the conversation tool `stay_silent`, offered only in a run no one watches (`unattendedTools`): the model
 * calls it when the prompt's conditions are not met and there is nothing to tell, and the run then posts nothing
 * (`unattendedResult`), whatever text the model wrote besides.
 *
 * @returns A tool that does nothing but return `{ silent: true }`; the call itself is what is looked at.
 */
export function staySilentTool(): ConversationTool<
	StaySilentInput,
	StaySilentOutput
> {
	return {
		name: STAY_SILENT_TOOL,
		description: [
			"Post nothing from this run.",
			"Call it when the prompt's conditions are not met or there is nothing new to tell, instead of writing that there is nothing.",
			"Once called, nothing you write in this run is posted.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				reason: {
					type: "string",
					description:
						"Why there is nothing to tell, in one short sentence. Kept in the logs, never posted.",
				},
			},
			required: [],
			additionalProperties: false,
		},
		readOnly: true,
		async run() {
			return { silent: true };
		},
	};
}
