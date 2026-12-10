import type { ConversationTool } from "../../types";

/** The description of every tool built by {@link unavailableTool}, by which tests tell them from the real ones. */
export const UNAVAILABLE_TOOL_DESCRIPTION =
	"Not available now: call it when the posts ask for what this tool does, and it returns the reason to reply with.";

/** What a tool built by {@link unavailableTool} returns: the reason, posted to the thread as it is. */
export interface UnavailableToolOutput {
	reply: string;
}

/**
 * Builds a stand-in for a conversation tool held back in this turn (the thread's request is in the wrong state, the
 * user has no GitHub link, the channel is not bound, ...), under the held-back tool's name. Calling it does nothing
 * but return `reason` as `reply`, so the thread gets the reason word for word from code rather than from the model
 * copying it out of the prompt.
 *
 * Register it in the turn's `ToolRegistry` in place of the real tool; never for a tool the deployment or an admin
 * turned off, which stays out of the turn altogether.
 *
 * @param name The held-back tool's name.
 * @param reason The reason to give, in the thread's language.
 * @returns A tool that takes any input.
 */
export function unavailableTool(
	name: string,
	reason: string,
): ConversationTool<unknown, UnavailableToolOutput> {
	return {
		name,
		description: UNAVAILABLE_TOOL_DESCRIPTION,
		inputSchema: { type: "object", properties: {}, additionalProperties: true },
		async run() {
			return { reply: reason };
		},
	};
}
