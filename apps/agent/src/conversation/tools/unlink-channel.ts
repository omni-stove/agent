import { requestChannelUnbinding } from "../../channels/binding";
import type { ChatChannel } from "../../channels/resolver";
import type {
	ConversationTool,
	GitHubOperations,
	RepoName,
	UserRegistry,
} from "../../types";
import { ToolError } from "../errors";

/** `unlink_channel` takes no input; the channel is the turn's. */
export type UnlinkChannelInput = Record<string, never>;

/** What `unlink_channel` returns to the model. */
export interface UnlinkChannelOutput {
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
	channel: ChatChannel;
	now?: () => number;
}): ConversationTool<UnlinkChannelInput, UnlinkChannelOutput> {
	return {
		name: "unlink_channel",
		description: [
			"Open a pull request that removes this channel's binding to its GitHub repository, so that requests in",
			"this channel are no longer filed. Call it only when the posts ask to unbind this channel; to bind it to",
			"another repository, use link_channel instead. After it succeeds, say in one line that the pull request",
			"was opened, with its link, and that it takes effect once merged and deployed.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {},
			additionalProperties: false,
		},
		async run(_input, context) {
			const outcome = await requestChannelUnbinding(
				{ github: deps.github, users: deps.users, now: deps.now },
				{ actor: context.user, channel: deps.channel },
			);
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			return { pull_request_url: outcome.url, previous_repo: outcome.previous };
		},
	};
}
