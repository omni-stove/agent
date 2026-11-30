import { requestChannelBinding } from "../../channels/binding";
import type { ChatChannel } from "../../channels/resolver";
import type {
	ConversationTool,
	GitHubOperations,
	RepoName,
	UserRegistry,
} from "../../types";
import { ToolError } from "../errors";

/** The input of `link_channel`, as the model sends it. */
export interface LinkChannelInput {
	repo: string;
}

/** What `link_channel` returns to the model. */
export interface LinkChannelOutput {
	pull_request_url: string;
	/** The repo the channel was bound to before, or `null` if it was not. */
	previous_repo: RepoName | null;
}

/**
 * Builds the conversation tool `link_channel`, which opens a pull request binding the turn's channel to a repo
 * (see `requestChannelBinding`). The binding takes effect after the pull request is merged and deployed.
 *
 * @param deps `channel` is the channel of the thread the turn is in.
 */
export function linkChannelTool(deps: {
	github: GitHubOperations;
	users: UserRegistry;
	channel: ChatChannel;
	now?: () => number;
}): ConversationTool<LinkChannelInput, LinkChannelOutput> {
	return {
		name: "link_channel",
		description: [
			"Open a pull request that makes requests in this channel go to the given GitHub repository.",
			"Call it only when the posts ask to bind or change this channel's repository and name the repository.",
			"After it succeeds, say in one line that the pull request was opened, with its link, and that it takes",
			"effect once merged and deployed.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				repo: {
					type: "string",
					description:
						"The repository as owner/name or its github.com URL, as the user wrote it.",
				},
			},
			required: ["repo"],
			additionalProperties: false,
		},
		async run(input, context) {
			const outcome = await requestChannelBinding(
				{ github: deps.github, users: deps.users, now: deps.now },
				{
					actor: context.user,
					channel: deps.channel,
					repo: typeof input.repo === "string" ? input.repo : "",
				},
			);
			if (!outcome.ok) {
				throw new ToolError(outcome.reason);
			}
			return { pull_request_url: outcome.url, previous_repo: outcome.previous };
		},
	};
}
