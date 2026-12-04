import { unbindChannelFrom } from "../../channels/binding";
import { channelWords } from "../../channels/messages";
import type { ChatChannel } from "../../channels/resolver";
import type { ChannelBindingStore } from "../../channels/store";
import type { ConversationTool, RepoName, UserRegistry } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { ToolError } from "../errors";

/** `unlink_channel` takes no input; the channel is the turn's. */
export type UnlinkChannelInput = Record<string, never>;

/** What `unlink_channel` returns to the model. */
export interface UnlinkChannelOutput {
	/** The line to post to the thread. */
	reply: string;
	/** The repo the channel was bound to. */
	previous_repo: RepoName;
}

/**
 * Builds the conversation tool `unlink_channel`, which removes the turn's channel's binding at once (see
 * `unbindChannelFrom`).
 *
 * @param deps `channel` is the channel of the thread the turn is in.
 */
export function unlinkChannelTool(deps: {
	users: UserRegistry;
	admins: AdminCheck;
	bindings: ChannelBindingStore;
	channel: ChatChannel;
}): ConversationTool<UnlinkChannelInput, UnlinkChannelOutput> {
	return {
		name: "unlink_channel",
		description: [
			"Remove this channel's binding to its GitHub repository.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const outcome = await unbindChannelFrom(
				{ users: deps.users, admins: deps.admins, bindings: deps.bindings },
				{ actor: context.user, channel: deps.channel },
				context.locale,
			);
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			return {
				reply: channelWords(context.locale).unbound(outcome),
				previous_repo: outcome.previous,
			};
		},
	};
}
