import {
	byUrgency,
	CONDITION_LABELS,
	canRefix,
	conditionOf,
} from "../../pulls/status";
import type {
	ConversationTool,
	GitHubOperations,
	PullRequestsPost,
	RepoName,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";

/** What `list_pull_requests` returns to the model for each open pull request, most urgent first. */
export interface ListedPullRequest {
	number: number;
	title: string;
	author: string | null;
	/** Where it stands (e.g. 「🔴 コンフリクトで止まっている」). */
	condition: string;
	/** Whether the card offers 「修正をやり直す」 on it. */
	refixable: boolean;
	url: string;
}

/** What `list_pull_requests` returns: the model sees all but `posts`, which go to the thread as the card. */
export interface ListPullRequestsOutput {
	repo: RepoName;
	total_count: number;
	pulls: ListedPullRequest[];
	posts: [PullRequestsPost];
}

/** How many PRs the card lists. More than this does not fit a chat card. */
export const LISTED_PULLS = 20;

/**
 * Builds the conversation tool `list_pull_requests`, which reads the open pull requests of the repo the channel
 * is bound to and where each stands (conflicting, autofix given up, CI failing or running, review), and posts them
 * to the thread as a card with 「修正をやり直す」 on the stuck ones (see `pullRequestsCard`). The card lists at most
 * {@link LISTED_PULLS}.
 *
 * Offer it only to a registered user in a bound channel, in the turn's `ToolRegistry`; an unregistered caller is
 * refused all the same. It reads only; the button acts later, through `refixPullRequest`.
 *
 * @param deps `users` is the registry the caller is checked in; `repo` the channel's repo.
 * @feature list_pull_requests
 */
export function listPullRequestsTool(deps: {
	github: GitHubOperations;
	users: UserRegistry;
	repo: RepoName;
}): ConversationTool<Record<string, never>, ListPullRequestsOutput> {
	return {
		name: "list_pull_requests",
		description: [
			"Post a card that lists the open pull requests of the channel's repository.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {},
			required: [],
			additionalProperties: false,
		},
		async run(_input, context) {
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason, { final: true });
			}
			const read = await deps.github.listOpenPullRequests({
				repo: deps.repo,
				limit: LISTED_PULLS,
			});
			return {
				repo: deps.repo,
				total_count: read.totalCount,
				pulls: byUrgency(read.pulls).map((pull) => ({
					number: pull.number,
					title: pull.title,
					author: pull.author,
					condition: CONDITION_LABELS[conditionOf(pull)],
					refixable: canRefix(pull),
					url: pull.url,
				})),
				posts: [
					{
						kind: "pull_requests",
						repo: deps.repo,
						pulls: read.pulls,
						totalCount: read.totalCount,
					},
				],
			};
		},
	};
}
