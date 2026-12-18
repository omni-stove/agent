import type { ConversationTool } from "../../types";
import {
	type SendRelayDeps,
	type SendRelayInput,
	type SendRelayOutput,
	sendRelay,
} from "./send-relay";

/**
 * Builds the conversation tool `channel_post`, which delivers a text at once to the top level of another public
 * channel in the agent's name, with who asked and a link to the thread, and records it so that its first reply can
 * be told back to the thread (`sendRelay`). Anyone in the thread may use it. Register it in the turn's
 * `ToolRegistry` while the deployment can deliver to other channels.
 *
 * @returns A tool whose output is that of `sendRelay`.
 * @throws {ToolError} From `run`, as `sendRelay` refuses its input.
 * @feature channel_post
 */
export function channelPostTool(
	deps: SendRelayDeps,
): ConversationTool<SendRelayInput, SendRelayOutput> {
	return {
		name: "channel_post",
		description: [
			"Post right now at the top level of another public channel, in the agent's name with who asked and a link to this thread.",
			"Private channels and DMs are refused. When someone replies to the delivered post, this thread is told.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				text: {
					type: "string",
					description:
						"What to deliver, written from the thread's conclusion in the user's language.",
				},
				channel_id: {
					type: "string",
					description:
						"The ID of the channel to deliver to, from the channel's mention in the post.",
				},
				recipient_user_ids: {
					type: "array",
					items: { type: "string" },
					description:
						"The chat user IDs of the people the user asks to mention in the delivered post. Omit to mention no one.",
				},
			},
			required: ["text", "channel_id"],
			additionalProperties: false,
		},
		run(input, context) {
			return sendRelay(deps, input, context);
		},
	};
}
