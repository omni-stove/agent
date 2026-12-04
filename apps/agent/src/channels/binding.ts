import type { Locale } from "../i18n/locale";
import type {
	ChannelsConfig,
	ChannelsFile,
	ChatUser,
	GitHubOperations,
	RepoName,
	UserRegistry,
} from "../types";
import { checkAdmin, type Outcome } from "../users/access";
import type { AdminCheck } from "../users/admins";
import { isPlatformId } from "../users/registry";
import { channelWords } from "./messages";
import {
	type ChatChannel,
	channelKey,
	parseRepoName,
	validateChannelsConfig,
} from "./resolver";

/** Where the channel bindings live: this repo's apps/agent/config/channels.json on `main`. */
export const CHANNELS_FILE = {
	repo: "omni-stove/agent",
	base: "main",
	path: "apps/agent/config/channels.json",
} as const satisfies { repo: RepoName; base: string; path: string };

/**
 * Formats the bindings as channels.json is kept: one binding per line, so that binding a channel adds one line
 * and unbinding it removes one (apart from the comma of the line before, when it is the last of several).
 *
 * biome.json leaves channels.json out of the formatter, so Biome does not rewrite this output.
 */
export function formatChannelsConfig(config: ChannelsFile): string {
	const lines = config.channels.map(
		({ platform, channelId, repo, sentry, locale }) =>
			`\t\t{ "platform": ${JSON.stringify(platform)}, "channelId": ${JSON.stringify(channelId)}, "repo": ${JSON.stringify(repo)}${
				sentry === undefined
					? ""
					: `, "sentry": { "org": ${JSON.stringify(sentry.org)}, "project": ${JSON.stringify(sentry.project)} }`
			}${locale === undefined ? "" : `, "locale": ${JSON.stringify(locale)}`} }`,
	);
	// An empty list keeps its brackets on separate lines, so that the first binding and the last unbinding are
	// also one-line changes.
	const body = lines.length === 0 ? "" : `${lines.join(",\n")}\n`;
	return `{\n\t"channels": [\n${body}\t]\n}\n`;
}

/**
 * Returns `config` with `channel` bound to `repo`: an existing binding of the channel is replaced in place,
 * keeping its `locale` (its `sentry` belongs to the old repo and is dropped), otherwise the binding is appended.
 *
 * @returns The new config and the repo the channel was bound to before (`null` if it was not).
 */
export function bindChannel(
	config: ChannelsConfig,
	channel: ChatChannel,
	repo: RepoName,
): { config: ChannelsConfig; previous: RepoName | null } {
	const key = channelKey(channel);
	const index = config.channels.findIndex((b) => channelKey(b) === key);
	if (index === -1) {
		const binding = { ...channel, repo };
		return {
			config: { ...config, channels: [...config.channels, binding] },
			previous: null,
		};
	}
	const { locale } = config.channels[index];
	const binding = {
		...channel,
		repo,
		...(locale === undefined ? {} : { locale }),
	};
	const channels = config.channels.with(index, binding);
	return {
		config: { ...config, channels },
		previous: config.channels[index].repo as RepoName,
	};
}

/**
 * Opens a pull request, as the agent App, that binds `channel` to `repo` in {@link CHANNELS_FILE}. The binding
 * takes effect once the pull request is merged and the Worker deployed.
 *
 * The file is read from GitHub rather than taken from the bundled copy, so bindings merged but not yet deployed
 * are kept.
 *
 * @param deps `now` (Unix epoch milliseconds, default `Date.now`) makes the branch name unique.
 * @param input `actor` is the user asking, who must be a registered admin (`checkAdmin`); `repo` as they typed
 *   it (`owner/name` or its github.com URL).
 * @param locale The language of the reason; the pull request itself is written in Japanese.
 * @returns The pull request and the repo as read, or a reason: the actor is not a registered admin, the repo is not valid, or the channel is
 *   already bound to it on `main`.
 * @throws {GitHubError} If GitHub refuses or cannot be reached; its `reason` can be posted to the thread.
 * @throws {Error} If channels.json on `main` is not valid JSON or not valid bindings.
 */
export async function requestChannelBinding(
	deps: {
		github: GitHubOperations;
		users: UserRegistry;
		admins: AdminCheck;
		now?: () => number;
	},
	input: { actor: ChatUser; channel: ChatChannel; repo: string },
	locale: Locale,
): Promise<
	Outcome<{
		url: string;
		number: number;
		repo: RepoName;
		previous: RepoName | null;
	}>
> {
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	const repo = parseRepoName(input.repo);
	if (repo === null) {
		return { ok: false, reason: channelWords(locale).invalidRepo(input.repo) };
	}
	if (!isPlatformId(input.channel.channelId)) {
		throw new Error(
			`channel ID ${JSON.stringify(input.channel.channelId)} cannot be written to channels.json`,
		);
	}
	const current = await readChannelsFile(deps.github);
	const { config, previous } = bindChannel(current, input.channel, repo);
	if (previous === repo) {
		return { ok: false, reason: channelWords(locale).alreadyBound(repo) };
	}
	const channel = channelKey(input.channel);
	const title =
		previous === null
			? `チャンネル ${channel} を ${repo} に紐付ける`
			: `チャンネル ${channel} の紐付けを ${previous} から ${repo} に変える`;
	const pull = await deps.github.openPullRequest({
		repo: CHANNELS_FILE.repo,
		base: CHANNELS_FILE.base,
		branch: branchName("bind-channel", input.channel, deps.now),
		commitMessage: title,
		title,
		body: [
			`${actor.user.githubLogin} さんの依頼で、チャンネル ${channel} の依頼の起票先を ${repo} にします。`,
			"",
			"merge して Worker をデプロイした後から効きます。",
			"",
		].join("\n"),
		files: [
			{ path: CHANNELS_FILE.path, content: formatChannelsConfig(config) },
		],
	});
	return { ok: true, url: pull.url, number: pull.number, repo, previous };
}

/**
 * Opens a pull request, as the agent App, that removes `channel`'s binding from {@link CHANNELS_FILE}, so that
 * requests in the channel are refused again. The change takes effect once the pull request is merged and the
 * Worker deployed.
 *
 * As with {@link requestChannelBinding}, the file is read from GitHub rather than taken from the bundled copy.
 *
 * @param deps `now` (Unix epoch milliseconds, default `Date.now`) makes the branch name unique.
 * @param input `actor` is the user asking, who must be a registered admin (`checkAdmin`).
 * @param locale The language of the reason; the pull request itself is written in Japanese.
 * @returns The pull request and the repo the channel was bound to, or a reason: the actor is not a registered
 *   admin, or the channel is not bound on `main`.
 * @throws {GitHubError} If GitHub refuses or cannot be reached; its `reason` can be posted to the thread.
 * @throws {Error} If channels.json on `main` is not valid JSON or not valid bindings.
 */
export async function requestChannelUnbinding(
	deps: {
		github: GitHubOperations;
		users: UserRegistry;
		admins: AdminCheck;
		now?: () => number;
	},
	input: { actor: ChatUser; channel: ChatChannel },
	locale: Locale,
): Promise<Outcome<{ url: string; number: number; previous: RepoName }>> {
	const actor = await checkAdmin(deps, input.actor, locale);
	if (!actor.ok) {
		return actor;
	}
	const current = await readChannelsFile(deps.github);
	const { config, previous } = unbindChannel(current, input.channel);
	if (previous === null) {
		return { ok: false, reason: channelWords(locale).nothingToUnbind };
	}
	const channel = channelKey(input.channel);
	const title = `チャンネル ${channel} の ${previous} への紐付けを外す`;
	const pull = await deps.github.openPullRequest({
		repo: CHANNELS_FILE.repo,
		base: CHANNELS_FILE.base,
		branch: branchName("unbind-channel", input.channel, deps.now),
		commitMessage: title,
		title,
		body: [
			`${actor.user.githubLogin} さんの依頼で、チャンネル ${channel} と ${previous} の紐付けを外します。以後このチャンネルの依頼は起票されません。`,
			"",
			"merge して Worker をデプロイした後から効きます。",
			"",
		].join("\n"),
		files: [
			{ path: CHANNELS_FILE.path, content: formatChannelsConfig(config) },
		],
	});
	return { ok: true, url: pull.url, number: pull.number, previous };
}

/**
 * Returns `config` without `channel`'s binding, the other bindings kept in order. The counterpart of
 * {@link bindChannel}.
 *
 * @returns The new config and the repo the channel was bound to (`null`, with `config` unchanged, if it was
 *   not).
 */
export function unbindChannel(
	config: ChannelsConfig,
	channel: ChatChannel,
): { config: ChannelsConfig; previous: RepoName | null } {
	const key = channelKey(channel);
	const index = config.channels.findIndex((b) => channelKey(b) === key);
	if (index === -1) {
		return { config, previous: null };
	}
	return {
		config: { ...config, channels: config.channels.toSpliced(index, 1) },
		previous: config.channels[index].repo as RepoName,
	};
}

function branchName(
	prefix: string,
	channel: ChatChannel,
	now: (() => number) | undefined,
): string {
	const branchChannel = channelKey(channel).replace(/[^A-Za-z0-9_-]/g, "-");
	return `agent/${prefix}-${branchChannel}-${(now ?? Date.now)().toString(36)}`;
}

async function readChannelsFile(
	github: GitHubOperations,
): Promise<ChannelsConfig> {
	const text = await github.readFile({
		repo: CHANNELS_FILE.repo,
		path: CHANNELS_FILE.path,
		ref: CHANNELS_FILE.base,
	});
	return parseChannelsFile(text);
}

function parseChannelsFile(text: string): ChannelsConfig {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (cause) {
		throw new Error(
			`${CHANNELS_FILE.path} on ${CHANNELS_FILE.base} is not valid JSON`,
			{ cause },
		);
	}
	try {
		return validateChannelsConfig(value);
	} catch (cause) {
		throw new Error(
			`${CHANNELS_FILE.path} on ${CHANNELS_FILE.base} has invalid bindings`,
			{ cause },
		);
	}
}
