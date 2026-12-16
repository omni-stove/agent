import type { Locale } from "../i18n/locale";
import type { ChatUser, RepoName, UserRegistry } from "../types";
import { checkAdmin, invalidInput, type Outcome } from "../users/access";
import type { AdminCheck } from "../users/admins";
import { isPlatformId } from "../users/registry";
import { channelWords } from "./messages";
import { type ChatChannel, channelKey, parseRepoName } from "./resolver";
import type { ChannelBindingStore } from "./store";

/**
 * Binds `channel` to `repo` at once, for `input.actor`, who must be a registered admin of the agent
 * (`checkAdmin`).
 *
 * @param input `actor` is the user asking; `repo` as they typed it (`owner/name` or its github.com URL).
 * @param locale The language of the reason.
 * @returns The repo as read and the one the channel was bound to before (`null` if it was not), or a reason: the
 *   actor is not a registered admin, the repo is not valid, or the channel is already bound to it.
 * @throws {Error} If the stored bindings are not valid.
 * @feature channel_binding
 */
export async function bindChannelTo(
	deps: {
		users: UserRegistry;
		admins: AdminCheck;
		bindings: ChannelBindingStore;
	},
	input: { actor: ChatUser; channel: ChatChannel; repo: string },
	locale: Locale,
): Promise<Outcome<{ repo: RepoName; previous: RepoName | null }>> {
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	const repo = parseRepoName(input.repo);
	if (repo === null) {
		return invalidInput(channelWords(locale).invalidRepo(input.repo));
	}
	if (!isPlatformId(input.channel.channelId)) {
		throw new Error(
			`channel ID ${JSON.stringify(input.channel.channelId)} cannot be bound`,
		);
	}
	if ((await boundRepo(deps.bindings, input.channel)) === repo) {
		return { ok: false, reason: channelWords(locale).alreadyBound(repo) };
	}
	const previous = await deps.bindings.bind({
		channel: input.channel,
		repo,
		actor: actor.user.githubLogin,
	});
	return { ok: true, repo, previous };
}

/**
 * Removes `channel`'s binding at once, so that requests in the channel are refused again, for `input.actor`, who
 * must be a registered admin of the agent (`checkAdmin`). The counterpart of {@link bindChannelTo}.
 *
 * @param input `actor` is the user asking.
 * @param locale The language of the reason.
 * @returns The repo the channel was bound to, or a reason: the actor is not a registered admin, or the channel is
 *   not bound.
 * @feature channel_binding
 */
export async function unbindChannelFrom(
	deps: {
		users: UserRegistry;
		admins: AdminCheck;
		bindings: ChannelBindingStore;
	},
	input: { actor: ChatUser; channel: ChatChannel },
	locale: Locale,
): Promise<Outcome<{ previous: RepoName }>> {
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	const previous = await deps.bindings.unbind({
		channel: input.channel,
		actor: actor.user.githubLogin,
	});
	if (previous === null) {
		return { ok: false, reason: channelWords(locale).nothingToUnbind };
	}
	return { ok: true, previous };
}

async function boundRepo(
	bindings: ChannelBindingStore,
	channel: ChatChannel,
): Promise<RepoName | null> {
	const key = channelKey(channel);
	const binding = (await bindings.load()).channels.find(
		(each) => channelKey(each) === key,
	);
	return (binding?.repo as RepoName | undefined) ?? null;
}
