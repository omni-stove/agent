import { requestChannelUnbinding } from "../../channels/binding";
import { channelWords } from "../../channels/messages";
import type { ChatChannel } from "../../channels/resolver";
import type {
	ConversationTool,
	GitHubOperations,
	RepoName,
	UserRegistry,
} from "../../types";
import type { AdminCheck } from "../../users/admins";
import { ToolError } from "../errors";

/** `unlink_channel` takes no input; the channel is the turn's. */
export type UnlinkChannelInput = Record<string, never>;

/** What `unlink_channel` returns to the model. */
export interface UnlinkChannelOutput {
	/** The line to post to the thread. */
	reply: string;
	pull_request_url: string;
	/** The repo the channel is bound to until the pull request is merged and deployed. */
	previous_repo: RepoName;
}

/**
 * Builds the conversation tool `unlink_channel`, which opens a pull request removing the turn's channel's
 * binding (see `requestChannelUnbinding`). The change takes effect after the pull request is merged and
 * deployed.
 *
 * @param deps `channel` is the channel of the thread the turn is in.
 */
export function unlinkChannelTool(deps: {
	github: GitHubOperations;
	users: UserRegistry;
	admins: AdminCheck;
	channel: ChatChannel;
	now?: () => number;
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
			const outcome = await requestChannelUnbinding(
				{
					github: deps.github,
					users: deps.users,
					admins: deps.admins,
					now: deps.now,
				},
				{ actor: context.user, channel: deps.channel },
				context.locale,
			);
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			return {
				reply: channelWords(context.locale).unbindingOpened(outcome),
				pull_request_url: outcome.url,
				previous_repo: outcome.previous,
			};
		},
	};
}
