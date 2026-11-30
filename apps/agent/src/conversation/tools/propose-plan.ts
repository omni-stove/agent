import { openParentIssue } from "../../github/parent-issue";
import type { ThreadStore } from "../../questions/store";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRef,
	RepoName,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import type { ThreadDirectory } from "../thread-directory";

/** The input of `propose_plan`, as the model sends it. */
export interface ProposePlanInput {
	title: string;
	delegate_all: boolean;
}

/** What `propose_plan` returns to the model. */
export interface ProposePlanOutput {
	/** The line to post to the thread: 「計画しています」 and the parent issue's link. */
	reply: string;
	issue_url: string;
	delegate_all: boolean;
	/** Set when the issue was created but the thread could not be recorded for the planner's result. */
	warning: string | null;
}

// GitHub rejects longer issue titles.
const MAX_TITLE_LENGTH = 256;

/**
 * Builds the conversation tool `propose_plan`, which files the user's request as a parent issue labelled
 * `planning` on the channel's repo, so the planner starts on it.
 *
 * The issue body is the posts of the turn as the user wrote them (the planner reads it as the request); the
 * model only writes the title and says whether everything is left to the agent. The request is stored in the
 * thread's SQLite before GitHub is called, so only one request of the thread is planned at a time; if the
 * issue cannot be created it is cancelled again.
 *
 * @param deps `repo` is the channel's repo; `posts` the turn's posts; `threadUrl` the thread's permalink for
 *   the issue body.
 */
export function proposePlanTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	directory: ThreadDirectory;
	repo: RepoName;
	threadId: string;
	threadUrl: string;
	posts: readonly string[];
}): ConversationTool<ProposePlanInput, ProposePlanOutput> {
	return {
		name: "propose_plan",
		description: [
			"File the user's request to change the channel's repository as a parent issue and start the planner on it.",
			"Call it when the posts ask for something to be built, changed or fixed. The issue body is the user's posts",
			"as written, so pass only a short title. Set delegate_all to true only when the user explicitly leaves every",
			"decision to the agent (e.g. 「全部任せて」「判断はお任せ」). After it succeeds, post `reply` as it is.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				title: {
					type: "string",
					description:
						"A short issue title summarizing the request, in the user's language.",
				},
				delegate_all: {
					type: "boolean",
					description:
						"Whether the user left every open question to the agent at the time of the request.",
				},
			},
			required: ["title", "delegate_all"],
			additionalProperties: false,
		},
		async run(input, context) {
			const title = typeof input.title === "string" ? input.title.trim() : "";
			if (title === "") {
				throw new ToolError("Issue のタイトルが空です");
			}
			const request = deps.posts
				.map((post) => post.trim())
				.filter((post) => post !== "")
				.join("\n\n");
			if (request === "") {
				throw new ToolError("依頼の文が空です");
			}
			const actor = await checkRegistered(deps.users, context.user);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const delegateAll = input.delegate_all === true;
			const opened = deps.store.openRequest({
				repo: deps.repo,
				delegateAll,
				requestedBy: context.user,
			});
			if (opened === null) {
				throw new ToolError(
					"このスレッドの依頼はまだ計画中か回答待ちです。別の依頼は新しいスレッドでお願いします",
				);
			}
			let issue: IssueRef;
			try {
				issue = await openParentIssue(deps.github, {
					repo: deps.repo,
					title: truncate(title, MAX_TITLE_LENGTH),
					request,
					threadUrl: deps.threadUrl,
				});
			} catch (error) {
				deps.store.transition(opened.id, "planning", "cancelled");
				throw error;
			}
			deps.store.attachIssue(opened.id, issue.number);
			let warning: string | null = null;
			try {
				await deps.directory.link({
					threadId: deps.threadId,
					repo: deps.repo,
					issueNumber: issue.number,
				});
			} catch (error) {
				console.error("failed to record the thread of", issue.url, error);
				warning =
					"親 Issue は作りましたが、スレッドとの対応を保存できなかったため、計画の結果をこのスレッドに返せないかもしれません。親 Issue のコメントを見てください";
			}
			return {
				reply: `計画しています: ${issue.url}`,
				issue_url: issue.url,
				delegate_all: delegateAll,
				warning,
			};
		},
	};
}

function truncate(text: string, max: number): string {
	const chars = [...text];
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
