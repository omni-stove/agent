import { openParentIssue, startPlanner } from "../../github/parent-issue";
import type { ThreadStore } from "../../questions/store";
import type {
	ReferenceLedger,
	ReferenceReader,
	ReferenceSnapshot,
} from "../../references/types";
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
	/** Links to materials for the planner, as the user wrote them; omitted or empty when there are none. */
	reference_urls?: string[];
}

/** What `propose_plan` returns to the model. */
export interface ProposePlanOutput {
	/** The line to post to the thread: 「計画しています」 and the parent issue's link. */
	reply: string;
	issue_url: string;
	delegate_all: boolean;
	/** The titles of the materials registered on the issue, in the order given. */
	references: string[];
	/** Set when the issue was created but the thread could not be recorded for the planner's result. */
	warning: string | null;
}

// GitHub rejects longer issue titles.
const MAX_TITLE_LENGTH = 256;
// Each material is read in full while the user waits for the reply; more than this belongs in a follow-up.
const MAX_REFERENCES = 5;

/**
 * Builds the conversation tool `propose_plan`, which files the user's request as a parent issue labelled
 * `planning` on the channel's repo, so the planner starts on it.
 *
 * The issue body is the user's posts as written (the planner reads it as the request); the
 * model only writes the title and says whether everything is left to the agent. The request is stored in the
 * thread's SQLite before GitHub is called, so only one request of the thread is planned at a time; if the
 * issue cannot be created it is cancelled again.
 *
 * Materials in `reference_urls` are all read with the caller's permissions before anything is filed, so an
 * unreadable one stops the request with its reason. They are then registered on the issue before the
 * `planning` label is added, so the planner's first run reads them. If registering them or adding the label
 * fails, the request is cancelled and the reason names the issue left without the planner.
 *
 * @param deps `repo` is the channel's repo; `posts` the user's posts that make the request (the turn's, after
 *   their earlier ones in the thread since its latest request); `threadUrl` the thread's permalink for
 *   the issue body.
 */
export function proposePlanTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	directory: ThreadDirectory;
	reader: ReferenceReader;
	ledger: ReferenceLedger;
	repo: RepoName;
	threadId: string;
	threadUrl: string;
	posts: readonly string[];
}): ConversationTool<ProposePlanInput, ProposePlanOutput> {
	return {
		name: "propose_plan",
		description: [
			"File the user's request to change the channel's repository as a parent issue and start the planner on it.",
			"Call it when the posts say what to build, change or fix; when they leave that to you, ask what to build",
			"instead. The issue body is the user's posts as written, so pass only a short title. Set delegate_all to true only when the user explicitly leaves every",
			"decision to the agent (e.g. 「全部任せて」「判断はお任せ」). Put every link the user gives as material for",
			"the request (a Slack thread, a Notion page or database, or a Google Docs, Sheets, Slides or Drive file) in",
			"reference_urls; they are read before the issue is filed. After it",
			"succeeds, post `reply` as it is.",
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
				reference_urls: {
					type: "array",
					items: { type: "string" },
					description:
						"Links to materials for the request, exactly as they appear in the posts. Omit when there are none.",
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
			const urls = referenceUrls(input.reference_urls);
			if (urls.length > MAX_REFERENCES) {
				throw new ToolError(
					`一度に渡せる資料は ${MAX_REFERENCES} 件までです。残りは依頼の後に送ってください`,
				);
			}
			const snapshots: ReferenceSnapshot[] = [];
			for (const url of urls) {
				snapshots.push(await deps.reader.read(url, context.user));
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
					startPlanner: snapshots.length === 0,
				});
			} catch (error) {
				deps.store.transition(opened.id, "planning", "cancelled");
				throw error;
			}
			deps.store.attachIssue(opened.id, issue.number);
			const titles: string[] = [];
			if (snapshots.length > 0) {
				try {
					for (const snapshot of snapshots) {
						const stored = await deps.ledger.add(
							{ repo: deps.repo, issueNumber: issue.number },
							snapshot,
						);
						titles.push(stored.title);
					}
					await startPlanner(deps.github, {
						repo: deps.repo,
						issue: issue.number,
					});
				} catch (error) {
					console.error("failed to start the planner on", issue.url, error);
					deps.store.transition(opened.id, "planning", "cancelled");
					throw new ToolError(
						`親 Issue ${issue.url} は作りましたが、資料の登録か planner の起動に失敗したため計画を始めていません。その Issue を閉じて、もう一度依頼してください`,
					);
				}
			}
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
				reply:
					titles.length === 0
						? `計画しています: ${issue.url}`
						: `計画しています: ${issue.url}\n判断材料: ${titles.join("、")}`,
				issue_url: issue.url,
				delegate_all: delegateAll,
				references: titles,
				warning,
			};
		},
	};
}

function referenceUrls(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const urls = value
		.filter((url): url is string => typeof url === "string")
		.map((url) => url.trim())
		.filter((url) => url !== "");
	return [...new Set(urls)];
}

function truncate(text: string, max: number): string {
	const chars = [...text];
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
