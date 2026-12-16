import type { CardElement } from "chat";
import type { ChatChannel } from "../channels/resolver";
import { DEFAULT_LOCALE } from "../i18n/locale";
import type {
	ChannelBinding,
	GitHubOperations,
	StalledPullRequestNotice,
	UserRegistry,
} from "../types";
import { stalledPullRequestCard } from "./card";
import { mentionsOf } from "./digest";

/**
 * What {@link notifyStalledPullRequest} did, for the log.
 *
 * - `unbound`: no channel is bound to the repo.
 * - `closed`: the PR is merged or closed.
 * - `moving`: the PR is no longer stuck (pushed since the CI Gate comment, or no longer conflicting).
 * - `posted`: the card was posted to `channels` channels; `failures` more failed and were logged.
 */
export type StalledNoticeOutcome =
	| { kind: "unbound" }
	| { kind: "closed" }
	| { kind: "moving" }
	| { kind: "posted"; channels: number; failures: number };

/**
 * Tells the channels bound to the PR's repo that it was left for a person, with `stalledPullRequestCard` in the
 * channel's `locale` at the top level of each, mentioning its author if registered on the channel's platform, and otherwise its reviewers and assignees who
 * are registered. It is for PRs no thread follows, whose stall would otherwise reach no one until the next morning's list.
 *
 * The PR is read again from GitHub first, as the card shows where it stands now; one that is closed or no longer
 * stuck is not posted. A conflict notice also stands while GitHub calls the PR conflicting, since a merge into its
 * base leaves no CI Gate comment. Called by the ingress Agent for the GitHub webhook and for `tellConflicts`,
 * which keep a notice from being posted twice.
 *
 * @param deps `channels` are the channel bindings; `post` posts a card at the top level of a channel.
 * @throws If reading the PR fails, or posting fails in every bound channel, so that the webhook answers 500 and
 *   the delivery can be sent again.
 * @feature list_pull_requests
 */
export async function notifyStalledPullRequest(
	deps: {
		github: Pick<GitHubOperations, "getOpenPullRequest">;
		users: Pick<UserRegistry, "findByGitHubLogins">;
		channels: readonly ChannelBinding[];
		post: (channel: ChatChannel, card: CardElement) => Promise<unknown>;
	},
	notice: StalledPullRequestNotice,
): Promise<StalledNoticeOutcome> {
	const bound = deps.channels.filter(
		(binding) => binding.repo.toLowerCase() === notice.repo.toLowerCase(),
	);
	if (bound.length === 0) {
		return { kind: "unbound" };
	}
	const pull = await deps.github.getOpenPullRequest({
		repo: notice.repo,
		pull: notice.prNumber,
	});
	if (pull === null) {
		return { kind: "closed" };
	}
	// Not conditionOf: a 「修正をやり直す」 run in progress reads as refixing, yet its own give-up comment must be told.
	const commented =
		pull.stalled !== null && pull.stalled.at >= pull.headCommittedAt;
	const conflicting =
		notice.stall === "conflict" && pull.mergeable === "conflicting";
	if (!commented && !conflicting) {
		return { kind: "moving" };
	}
	const logins = [
		...(pull.author === null ? [] : [pull.author]),
		...pull.reviewers,
		...pull.assignees,
	];
	let channels = 0;
	let failures = 0;
	let lastError: unknown;
	for (const binding of bound) {
		try {
			await deps.post(
				{ platform: binding.platform, channelId: binding.channelId },
				stalledPullRequestCard(
					// fixRequested is dropped so the card follows the CI Gate comment, not the run that left it.
					{ ...pull, fixRequested: false },
					await mentionsOf(deps.users, binding.platform, logins),
					binding.platform,
					binding.locale ?? DEFAULT_LOCALE,
				),
			);
			channels++;
		} catch (error) {
			failures++;
			lastError = error;
			console.error(
				`posting stalled PR ${notice.repo}#${notice.prNumber} to ${binding.platform}:${binding.channelId} failed`,
				error,
			);
		}
	}
	// Posting again to the channels that took it would repeat the card there, so only a total failure is retried.
	if (channels === 0) {
		throw lastError;
	}
	return { kind: "posted", channels, failures };
}
