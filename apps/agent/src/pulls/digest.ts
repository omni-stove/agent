import type { CardElement } from "chat";
import type { ChatChannel } from "../channels/resolver";
import type { MessagesClient } from "../conversation/conversation";
import { LISTED_PULLS } from "../conversation/tools/list-pull-requests";
import { DEFAULT_LOCALE } from "../i18n/locale";
import type {
	ChannelBinding,
	ChatUser,
	GitHubOperations,
	OpenPullRequest,
	Platform,
	RepoName,
	UserRegistry,
} from "../types";
import {
	type MergedPullRequestsPost,
	mergedPullRequestsCard,
	pullRequestsCard,
} from "./card";
import { mergedGist } from "./merged-gist";

/** What {@link postOpenPullRequests} or {@link postMergedPullRequests} did, for the log. */
export interface DigestReport {
	/** Channels the card was posted to. */
	posted: number;
	/** Channels skipped because their repo has no open pull request, or merged none in the window. */
	empty: number;
	/** Channels whose repo could not be read or whose post failed; each is logged. */
	failures: number;
}

/**
 * Posts each bound channel's open pull requests as the card `list_pull_requests` posts (see `pullRequestsCard`),
 * in the channel's `locale`, at the top level of the channel, mentioning each PR's assignees and requested reviewers who are registered on the
 * channel's platform. A channel whose repo has none is skipped. No model is involved.
 *
 * Run by the Worker's Cron Trigger through the ingress Agent. A repo bound to several channels is read once. A
 * channel that fails is logged and the others are still posted to. If the registered users cannot be read, the
 * card is posted with every login as plain `@login`, as there is no later run to post it again.
 *
 * @param deps `channels` are the bindings of channels.json; `post` posts a card at the top level of a channel.
 * @returns How many channels were posted to, skipped and failed.
 */
export async function postOpenPullRequests(deps: {
	github: Pick<GitHubOperations, "listOpenPullRequests">;
	users: Pick<UserRegistry, "findByGitHubLogins">;
	channels: readonly ChannelBinding[];
	post: (channel: ChatChannel, card: CardElement) => Promise<unknown>;
}): Promise<DigestReport> {
	const report: DigestReport = { posted: 0, empty: 0, failures: 0 };
	const reads = new Map<
		string,
		Promise<{ pulls: OpenPullRequest[]; totalCount: number }>
	>();
	for (const binding of deps.channels) {
		const repo = binding.repo as RepoName;
		try {
			let read = reads.get(repo);
			if (read === undefined) {
				read = deps.github.listOpenPullRequests({ repo, limit: LISTED_PULLS });
				reads.set(repo, read);
			}
			const { pulls, totalCount } = await read;
			if (totalCount === 0) {
				report.empty++;
				continue;
			}
			await deps.post(
				{ platform: binding.platform, channelId: binding.channelId },
				pullRequestsCard(
					{
						kind: "pull_requests",
					repo,
					pulls,
					totalCount,
						mentions: await mentionsOf(
							deps.users,
							binding.platform,
							pulls.flatMap((pull) => [...pull.assignees, ...pull.reviewers]),
						),
					},
					binding.locale ?? DEFAULT_LOCALE,
				),
			);
			report.posted++;
		} catch (error) {
			report.failures++;
			console.error(
				`posting the open pull requests of ${repo} to ${binding.platform}:${binding.channelId} failed`,
				error,
			);
		}
	}
	return report;
}

/** The window {@link postMergedPullRequests} sums up, in Unix epoch milliseconds, `until` excluded. */
export type MergeWindow = Pick<
	MergedPullRequestsPost,
	"period" | "since" | "until"
>;

// The most GitHub's search returns at once; the summary is made from these titles.
const SUMMARIZED_MERGED = 100;

/**
 * Posts to each bound channel how many pull requests its repo merged in `window` and what they changed, summarized
 * from their titles by the conversation model ({@link mergedGist}), as {@link mergedPullRequestsCard} in the
 * channel's `locale`, at the top level of the channel. A channel whose repo merged none is skipped. When the summary cannot be made, the card is
 * posted without it.
 *
 * Run by the Worker's Cron Triggers through the ingress Agent: daily since the previous weekday morning, and weekly.
 * A repo bound to several channels is read and summarized once. A channel that fails is logged and the others are
 * still posted to.
 *
 * @param deps `channels` are the bindings of channels.json; `post` posts a card at the top level of a channel;
 *   `messages` makes the summary.
 * @returns How many channels were posted to, skipped and failed.
 */
export async function postMergedPullRequests(deps: {
	github: Pick<GitHubOperations, "listMergedPullRequests">;
	messages: MessagesClient;
	channels: readonly ChannelBinding[];
	window: MergeWindow;
	post: (channel: ChatChannel, card: CardElement) => Promise<unknown>;
}): Promise<DigestReport> {
	const report: DigestReport = { posted: 0, empty: 0, failures: 0 };
	const reads = new Map<
		string,
		Promise<{ totalCount: number; gist: string | null }>
	>();
	const summarize = async (repo: RepoName) => {
		const { pulls, totalCount } = await deps.github.listMergedPullRequests({
			repo,
			since: deps.window.since,
			until: deps.window.until,
			limit: SUMMARIZED_MERGED,
		});
		return {
			totalCount,
			gist: totalCount === 0 ? null : await mergedGist(deps.messages, pulls),
		};
	};
	for (const binding of deps.channels) {
		const repo = binding.repo as RepoName;
		try {
			let read = reads.get(repo);
			if (read === undefined) {
				read = summarize(repo);
				reads.set(repo, read);
			}
			const { totalCount, gist } = await read;
			if (totalCount === 0) {
				report.empty++;
				continue;
			}
			await deps.post(
				{ platform: binding.platform, channelId: binding.channelId },
				mergedPullRequestsCard(
					{ ...deps.window, repo, totalCount, gist },
					binding.locale ?? DEFAULT_LOCALE,
				),
			);
			report.posted++;
		} catch (error) {
			report.failures++;
			console.error(
				`posting the merged pull requests of ${repo} to ${binding.platform}:${binding.channelId} failed`,
				error,
			);
		}
	}
	return report;
}

/**
 * Finds the chat users on `platform` registered for `githubLogins`, for the mentions of a pull request card. Used
 * by {@link postOpenPullRequests} and `notifyStalledPullRequest`.
 *
 * @returns The users of each login, keyed by the lowercased login; empty when the registry cannot be read (logged),
 *   so that the card is still posted with every login as plain `@login`.
 */
export async function mentionsOf(
	users: Pick<UserRegistry, "findByGitHubLogins">,
	platform: Platform,
	githubLogins: readonly string[],
): Promise<Record<string, ChatUser[]>> {
	if (githubLogins.length === 0) {
		return {};
	}
	let registered: Awaited<ReturnType<UserRegistry["findByGitHubLogins"]>>;
	try {
		registered = await users.findByGitHubLogins({ platform, githubLogins });
	} catch (error) {
		console.error(
			`reading the chat users of ${githubLogins.join(", ")} on ${platform} failed; posting without mentions`,
			error,
		);
		return {};
	}
	const mentions: Record<string, ChatUser[]> = {};
	for (const user of registered) {
		const key = user.githubLogin.toLowerCase();
		mentions[key] ??= [];
		mentions[key].push({ platform: user.platform, userId: user.userId });
	}
	return mentions;
}
