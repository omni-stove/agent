import { bindChannelTo, unbindChannelFrom } from "../../channels/binding";
import { channelWords } from "../../channels/messages";
import type { ChatChannel } from "../../channels/resolver";
import type { ChannelBindingStore } from "../../channels/store";
import type { ConversationTool, RepoName, UserRegistry } from "../../types";
import type { AdminCheck } from "../../users/admins";
import { refusalError } from "../errors";
import { actionProperty, type SetOrRemove, setOrRemove } from "./set-or-remove";

/** The input of `channel_binding`, as the model sends it. `repo` is read by `set` alone. */
export interface ChannelBindingInput {
	action: SetOrRemove;
	repo?: string;
}

/** What `channel_binding` returns to the model for `set`. */
export interface LinkChannelOutput {
	/** The line to post to the thread. */
	reply: string;
	/** The repo the channel was bound to before, or `null` if it was not. */
	previous_repo: RepoName | null;
}

/** What `channel_binding` returns to the model for `remove`. */
export interface UnlinkChannelOutput {
	/** The line to post to the thread. */
	reply: string;
	/** The repo the channel was bound to. */
	previous_repo: RepoName;
}

/**
 * Builds the conversation tool `channel_binding`, which changes the turn's channel's binding to a repo at once:
 *
 * - `set` binds the channel to `repo`, or rebinds it from another (see `bindChannelTo`).
 * - `remove` removes its binding (see `unbindChannelFrom`).
 *
 * Only a registered admin of the agent may do either. A refused call fails with a reason to post to the thread.
 *
 * @param deps `channel` is the channel of the thread the turn is in.
 */
export function channelBindingTool(deps: {
	users: UserRegistry;
	admins: AdminCheck;
	bindings: ChannelBindingStore;
	channel: ChatChannel;
}): ConversationTool<
	ChannelBindingInput,
	LinkChannelOutput | UnlinkChannelOutput
> {
	const reached = {
		users: deps.users,
		admins: deps.admins,
		bindings: deps.bindings,
	};
	return {
		name: "channel_binding",
		description: [
			"Bind or rebind this channel to a GitHub repository (set), or remove its binding (remove).",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				action: actionProperty(
					"set: bind or rebind this channel to repo; remove: remove its binding.",
				),
				repo: {
					type: "string",
					description:
						"For set: the repository as owner/name or its github.com URL. Not used by remove.",
				},
			},
			required: ["action"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = channelWords(context.locale);
			if (setOrRemove(input.action, context.locale) === "remove") {
				const outcome = await unbindChannelFrom(
					reached,
					{ actor: context.user, channel: deps.channel },
					context.locale,
				);
				if (!outcome.ok) {
					throw refusalError(outcome);
				}
				return {
					reply: words.unbound(outcome),
					previous_repo: outcome.previous,
				};
			}
			const outcome = await bindChannelTo(
				reached,
				{
					actor: context.user,
					channel: deps.channel,
					repo: typeof input.repo === "string" ? input.repo : "",
				},
				context.locale,
			);
			if (!outcome.ok) {
				throw refusalError(outcome);
			}
			return {
				reply: words.bound(outcome),
				previous_repo: outcome.previous,
			};
		},
	};
}
