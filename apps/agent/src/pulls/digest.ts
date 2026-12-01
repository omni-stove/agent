import type { CardElement } from "chat";
import type { ChatChannel } from "../channels/resolver";
import { LISTED_PULLS } from "../conversation/tools/list-pull-requests";
import type {
	ChannelBinding,
	ChatUser,
	GitHubOperations,
	OpenPullRequest,
	Platform,
	RepoName,
	UserRegistry,
} from "../types";
import { pullRequestsCard } from "./card";

/** What {@link postOpenPullRequests} did, for the log. */
export interface DigestReport {
	/** Channels the card was posted to. */
	posted: number;
	/** Channels skipped because their repo has no open pull request. */
	empty: number;
	/** Channels whose repo could not be read or whose post failed; each is logged. */
	failures: number;
}

/**
 * Posts each bound channel's open pull requests as the card `list_pull_requests` posts (see `pullRequestsCard`),
 * at the top level of the channel, mentioning each PR's assignees and requested reviewers who are registered on the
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
				pullRequestsCard({
					kind: "pull_requests",
					repo,
					pulls,
					totalCount,
					mentions: await mentionsOf(
						deps.users,
						binding.platform,
						pulls.flatMap((pull) => [...pull.assignees, ...pull.reviewers]),
					),
				}),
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
