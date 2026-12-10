import { GitHubError } from "../../github/errors";
import type { Locale } from "../../i18n/locale";
import type {
	ConversationTool,
	GitHubOperations,
	RepoName,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { fileIssueWords } from "./file-issue-messages";

/** The input of `file_issue`, as the model sends it. */
export interface FileIssueInput {
	title: string;
	/** The thread's discussion summarized by the model: background, what is wanted and what was decided. */
	body: string;
}

/** What `file_issue` returns to the model. */
export interface FileIssueOutput {
	/** The line to post to the thread. */
	reply: string;
	issue_number: number;
	issue_url: string;
}

// GitHub refuses a longer title with a 422 whose message does not tell the model what to fix.
const MAX_TITLE_LENGTH = 256;

/**
 * Builds the conversation tool `file_issue`, which files the thread's discussion as a GitHub issue in the
 * channel's repo without planning or implementing it. The model is to call it only when the user explicitly
 * asks not to plan or build it; an ordinary ask to file an issue goes to `propose_plan`.
 *
 * The issue is created with no labels, because `planning` starts the planner and `implementation` the issue
 * worker. It is not a request: nothing is recorded in the thread's requests, so `read_tree`, `replan` and the
 * reminders do not see it. The body ends with a link to the thread and the GitHub login of who asked. Only
 * registered users may call it. Register it in the turn's `ToolRegistry`.
 *
 * @param deps `repo` is the channel's repo (`null` for an unbound channel, which is refused); `threadUrl` the
 *   thread's permalink.
 * @returns A tool whose output is the created issue's number and URL, with a reply in the thread's language.
 * @throws {ToolError} From `run`, when the input is empty, the user is not registered, the channel has no repo,
 *   or GitHub refuses (with GitHub's reason).
 */
export function fileIssueTool(deps: {
	github: GitHubOperations;
	users: UserRegistry;
	repo: RepoName | null;
	threadUrl: string;
}): ConversationTool<FileIssueInput, FileIssueOutput> {
	return {
		name: "file_issue",
		description: [
			"File the thread's discussion as a GitHub issue in the channel's repo, without planning or implementing it.",
			"Use it only when the user explicitly asks not to plan or build it (\"計画はしないで Issue だけ作って\", \"just file it, don't plan it\").",
			"An ordinary ask to file an issue (\"Issue にしといて\", \"file this as an issue\") goes to propose_plan.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				title: {
					type: "string",
					description: "The issue title, in the user's language.",
				},
				body: {
					type: "string",
					description:
						"Markdown summary of the thread, self-contained, in the user's language: the background, what is wanted, and what was decided.",
				},
			},
			required: ["title", "body"],
			additionalProperties: false,
		},
		async run(input, context) {
			const words = fileIssueWords(context.locale);
			const title = typeof input.title === "string" ? input.title.trim() : "";
			if (title === "") {
				throw new ToolError(words.emptyTitle);
			}
			if (title.length > MAX_TITLE_LENGTH) {
				throw new ToolError(words.titleTooLong(MAX_TITLE_LENGTH));
			}
			const body = typeof input.body === "string" ? input.body.trim() : "";
			if (body === "") {
				throw new ToolError(words.emptyBody);
			}
			const actor = await checkRegistered(
				deps.users,
				context.user,
				context.locale,
			);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			if (deps.repo === null) {
				throw new ToolError(words.unboundChannel);
			}
			let issue: Awaited<ReturnType<GitHubOperations["createIssue"]>>;
			try {
				issue = await deps.github.createIssue({
					repo: deps.repo,
					title,
					body: filedIssueBody(
						body,
						deps.threadUrl,
						actor.user.githubLogin,
						context.locale,
					),
					labels: [],
				});
			} catch (error) {
				if (error instanceof GitHubError) {
					throw new ToolError(error.inLocale(context.locale).reason, {
						cause: error,
					});
				}
				throw error;
			}
			return {
				reply: words.filed(deps.repo, issue.number, issue.url),
				issue_number: issue.number,
				issue_url: issue.url,
			};
		},
	};
}

/**
 * Appends to a `file_issue` body a section with the thread's link and who asked.
 *
 * @param login The GitHub login of who asked, written without `@` so that filing does not notify them.
 */
export function filedIssueBody(
	body: string,
	threadUrl: string,
	login: string,
	locale: Locale,
): string {
	const words = fileIssueWords(locale);
	return [
		body.trimEnd(),
		"",
		words.footerHeading,
		"",
		words.threadLine(threadUrl),
		words.requesterLine(login),
		"",
	].join("\n");
}
