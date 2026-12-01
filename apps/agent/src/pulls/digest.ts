import type { CardElement } from "chat";
import type { ChatChannel } from "../channels/resolver";
import { LISTED_PULLS } from "../conversation/tools/list-pull-requests";
import type {
	ChannelBinding,
	GitHubOperations,
	OpenPullRequest,
	RepoName,
} from "../types";
import { parsePlatform } from "../users/registry";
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
 * at the top level of the channel. A channel whose repo has none is skipped. No model is involved.
 *
 * Run by the Worker's Cron Trigger through the ingress Agent. A repo bound to several channels is read once. A
 * channel that fails is logged and the others are still posted to.
 *
 * @param deps `channels` are the bindings of channels.json; `post` posts a card at the top level of a channel.
 * @returns How many channels were posted to, skipped and failed.
 */
export async function postOpenPullRequests(deps: {
	github: Pick<GitHubOperations, "listOpenPullRequests">;
	channels: readonly ChannelBinding[];
	post: (channel: ChatChannel, card: CardElement) => Promise<unknown>;
}): Promise<DigestReport> {
	const report: DigestReport = { posted: 0, empty: 0, failures: 0 };
	const reads = new Map<
		string,
		Promise<{ pulls: OpenPullRequest[]; totalCount: number }>
	>();
	for (const binding of deps.channels) {
		const platform = parsePlatform(binding.platform);
		if (platform === null) {
			continue;
		}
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
				{ platform, channelId: binding.channelId },
				pullRequestsCard({ kind: "pull_requests", repo, pulls, totalCount }),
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
