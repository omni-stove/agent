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
	ToolContext,
	UserRegistry,
} from "../../types";
import { invalidInput, type Outcome } from "../../users/access";
import type { AdminCheck } from "../../users/admins";
import { userWords } from "../../users/messages";
import { refusalError, ToolError } from "../errors";

/** What `channel_binding` does with the turn's channel's binding. */
export type ChannelBindingOperation = "bind" | "unbind";

const OPERATIONS: readonly ChannelBindingOperation[] = ["bind", "unbind"];

/** The input of `channel_binding`, as the model sends it. `repo` is read by `bind` alone. */
export interface ChannelBindingInput {
	operation: ChannelBindingOperation;
	repo?: string;
}

/** What `channel_binding` reaches; `channel` is the channel of the thread the turn is in. */
export interface ChannelBindingDeps {
	users: UserRegistry;
	admins: AdminCheck;
	bindings: ChannelBindingStore;
	channel: ChatChannel;
}

/** What `channel_binding` returns to the model for `bind` by an admin. */
export interface LinkChannelOutput {
	/** The line to post to the thread. */
	reply: string;
	/** The repo the channel was bound to before, or `null` if it was not. */
	previous_repo: RepoName | null;
}

/**
 * What `channel_binding` returns to the model for `bind` by one who is not an admin: the channel was left as it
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

/** What `channel_binding` returns to the model for `unbind`. */
export interface UnlinkChannelOutput {
	/** The line to post to the thread. */
	reply: string;
	/** The repo the channel was bound to. */
	previous_repo: RepoName;
}

/**
 * Builds the conversation tool `channel_binding`, which changes the turn's channel's binding to a repo at once:
 *
 * - `bind` binds the channel to `repo`, or rebinds it from another (see `bindChannelTo`). When the one asking is
 *   not an admin, it leaves the channel as it is and returns a line mentioning the admins of their platform
 *   (`AdminCheck.list`), telling who asks to bind it to which repo and that an admin binds it by asking the agent
 *   in the thread. When no admin to mention is known, it is refused as before.
 * - `unbind` removes its binding (see `unbindChannelFrom`); only an admin may.
 *
 * A refused call fails with a reason to post to the thread.
 *
 * @throws {ToolError} From `run`, when `operation` is neither `bind` nor `unbind`, with a reason that lists both, so
 *   that the model calls again (not final).
 *
 * @feature channel_binding
 */
export function channelBindingTool(
	deps: ChannelBindingDeps,
): ConversationTool<
	ChannelBindingInput,
	LinkChannelOutput | BindingRequestOutput | UnlinkChannelOutput
> {
	return {
		name: "channel_binding",
		description: [
			"Bind or rebind this channel to a GitHub repository (bind), or remove its binding (unbind).",
			"When the user is not an admin, bind binds nothing and instead asks the admins, by mention, to bind it; an admin then binds it by asking in this thread, with bind and the same repo.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: {
					type: "string",
					enum: [...OPERATIONS],
				},
				repo: {
					type: "string",
					description:
						"For bind: the repository as owner/name or its github.com URL. Not used by unbind.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "bind":
					return bind(deps, input, context);
				case "unbind":
					return unbind(deps, context);
				default:
					throw new ToolError(
						channelWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}

async function bind(
	deps: ChannelBindingDeps,
	input: ChannelBindingInput,
	context: ToolContext,
): Promise<LinkChannelOutput | BindingRequestOutput> {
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
			users: deps.users,
			bindings: deps.bindings,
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
		reply: channelWords(context.locale).bound(outcome),
		previous_repo: outcome.previous,
	};
}

async function unbind(
	deps: ChannelBindingDeps,
	context: ToolContext,
): Promise<UnlinkChannelOutput> {
	const outcome = await unbindChannelFrom(
		deps,
		{ actor: context.user, channel: deps.channel },
		context.locale,
	);
	if (!outcome.ok) {
		throw refusalError(outcome);
	}
	return {
		reply: channelWords(context.locale).unbound(outcome),
		previous_repo: outcome.previous,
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
