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
} from "../../types";

/** What `list_pull_requests` returns to the model for each open pull request, most urgent first. */
export interface ListedPullRequest {
	number: number;
	title: string;
	author: string | null;
	/** Where it stands, as the card shows it (e.g. 「🔴 コンフリクトで止まっている」). */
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
 * to the thread as a card with 「修正をやり直す」 on the stuck ones (see `pullRequestsCard`).
 *
 * Offer it only to a registered user in a bound channel, in the turn's `ToolRegistry`. It reads only; the button
 * acts later, through `refixPullRequest`.
 *
 * @param deps `repo` is the channel's repo.
 */
export function listPullRequestsTool(deps: {
	github: GitHubOperations;
	repo: RepoName;
}): ConversationTool<Record<string, never>, ListPullRequestsOutput> {
	return {
		name: "list_pull_requests",
		description: [
			"List the open pull requests of the repository this channel is bound to, with where each stands",
			"(conflicting, CI autofix given up, CI failing or running, changes requested, waiting for review, approved).",
			"Call it for questions about the repository's development as a whole, and for any progress question when",
			"read_tree is not offered.",
			"A card listing them, with a button that re-runs the autofix on each refixable one, is posted as the whole",
			"answer: when this is the only tool of the turn, your reply is not posted.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {},
			required: [],
			additionalProperties: false,
		},
		async run() {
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
