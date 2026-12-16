import { bindChannelTo, unbindChannelFrom } from "../../channels/binding";
import { channelWords } from "../../channels/messages";
import {
	type ChatChannel,
	channelKey,
	parseRepoName,
} from "../../channels/resolver";
import type { ChannelBindingStore } from "../../channels/store";
import type { Locale } from "../../i18n/locale";
import { mention } from "../../questions/card";
import type {
	ChatUser,
	ConversationTool,
	RepoName,
	UserRegistry,
} from "../../types";
import { invalidInput, type Outcome } from "../../users/access";
import type { AdminCheck } from "../../users/admins";
import { userWords } from "../../users/messages";
import { refusalError } from "../errors";
import { actionProperty, type SetOrRemove, setOrRemove } from "./set-or-remove";

/** The input of `channel_binding`, as the model sends it. `repo` is read by `set` alone. */
export interface ChannelBindingInput {
	action: SetOrRemove;
	repo?: string;
}

/** What `channel_binding` returns to the model for `set` by an admin. */
export interface LinkChannelOutput {
	/** The line to post to the thread. */
	reply: string;
	/** The repo the channel was bound to before, or `null` if it was not. */
	previous_repo: RepoName | null;
}

/**
 * What `channel_binding` returns to the model for `set` by one who is not an admin: the channel was left as it
 * was, and the admins were asked to bind it.
 */
export interface BindingRequestOutput {
	/** The line to post to the thread, mentioning the admins. */
	reply: string;
	/** The repo the requester asked for, which an admin binds by asking in the thread. */
	requested_repo: RepoName;
	/** The chat user IDs of the admins mentioned. */
	asked_admins: string[];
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
 * - `set` binds the channel to `repo`, or rebinds it from another (see `bindChannelTo`). When the one asking is
 *   not an admin, it leaves the channel as it is and returns a line mentioning the admins of their platform
 *   (`AdminCheck.list`), telling who asks to bind it to which repo and that an admin binds it by asking the agent
 *   in the thread. When no admin to mention is known, it is refused as before.
 * - `remove` removes its binding (see `unbindChannelFrom`); only an admin may.
 *
 * A refused call fails with a reason to post to the thread.
 *
 * @param deps `channel` is the channel of the thread the turn is in.
 * @feature channel_binding
 */
export function channelBindingTool(deps: {
	users: UserRegistry;
	admins: AdminCheck;
	bindings: ChannelBindingStore;
	channel: ChatChannel;
}): ConversationTool<
	ChannelBindingInput,
	LinkChannelOutput | BindingRequestOutput | UnlinkChannelOutput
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
			"When the user is not an admin, set binds nothing and instead asks the admins, by mention, to bind it; an admin then binds it by asking in this thread, with set and the same repo.",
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
			const repo = typeof input.repo === "string" ? input.repo : "";
			const actor = context.user;
			const actorIsAdmin = await deps.admins(actor);
			if (!actorIsAdmin) {
				const request = await requestBinding(
					deps,
					{ requester: actor, repo },
					context.locale,
				);
				if (request !== null) {
					if (!request.ok) {
						throw refusalError(request);
					}
					return {
						reply: request.reply,
						requested_repo: request.repo,
						asked_admins: request.admins,
					};
				}
			}
			const outcome = await bindChannelTo(
				{
					...reached,
					// Asking the platform again for the actor would repeat the call just made.
					admins: async (user) =>
						user === actor ? actorIsAdmin : deps.admins(user),
				},
				{ actor, channel: deps.channel, repo },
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

/**
 * Asks the admins of `input.requester`'s platform to bind `deps.channel` to `input.repo`, for one who is not an
 * admin.
 *
 * @returns `null` when no admin to mention is known, so the caller refuses as for any non-admin; otherwise the line
 *   mentioning the admins, the repo as read and the admins' user IDs, or a reason: the repo is not valid, or the
 *   channel is already bound to it.
 */
async function requestBinding(
	deps: {
		admins: AdminCheck;
		bindings: ChannelBindingStore;
		channel: ChatChannel;
	},
	input: { requester: ChatUser; repo: string },
	locale: Locale,
): Promise<Outcome<{
	reply: string;
	repo: RepoName;
	admins: string[];
}> | null> {
	const admins = (await deps.admins.list?.(input.requester.platform)) ?? [];
	if (admins.length === 0) {
		return null;
	}
	const repo = parseRepoName(input.repo);
	if (repo === null) {
		return invalidInput(channelWords(locale).invalidRepo(input.repo));
	}
	const key = channelKey(deps.channel);
	const bound = (await deps.bindings.load()).channels.find(
		(each) => channelKey(each) === key,
	);
	if (bound?.repo === repo) {
		return { ok: false, reason: channelWords(locale).alreadyBound(repo) };
	}
	return {
		ok: true,
		reply: userWords(locale).bindingRequested({
			admins: admins.map(mention),
			requester: mention(input.requester),
			repo,
		}),
		repo,
		admins: admins.map((admin) => admin.userId),
	};
}
