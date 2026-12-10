import type { ThreadStore } from "../../questions/store";
import type { ReferenceLedger, ReferenceReader } from "../../references/types";
import type {
	ConversationTool,
	GitHubOperations,
	IssueRunLookup,
	RepoName,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { ToolError } from "../errors";
import { fileRequest } from "../request-actions/file-request";
import type { RequestDirectory, ThreadDirectory } from "../thread-directory";
import type { ThreadFileDownloader } from "./create-freee-expense";
import type { RelatedRequest } from "./related-requests";
import { requestWords } from "./request-messages";

/** The input of `propose_plan`, as the model sends it. */
export interface ProposePlanInput {
	title: string;
	delegate_all: boolean;
	/** Links to materials for the planner, as the user wrote them; omitted or empty when there are none. */
	reference_urls?: string[];
	/** The numbers (from 1) of the turn's files to give the planner; omitted or empty when there are none. */
	reference_files?: number[];
	/**
	 * Whether the related requests a previous call returned were already weighed, so the request is filed without
	 * looking for them again.
	 */
	related_checked?: boolean;
	/** The parent issues of other requests the new one overlaps or follows, written into the issue for the planner. */
	related_issue_urls?: string[];
	/**
	 * Whether to file it as a follow-up of `related_issue_urls` straight for the issue worker, without the planner.
	 */
	follow_up?: boolean;
}

/** What `propose_plan` returns to the model. */
export type ProposePlanOutput = ProposePlanFiled | ProposePlanHeld;

/** The request was filed. */
export interface ProposePlanFiled {
	filed: true;
	/**
	 * The line to post to the thread: 「計画しています」 (「worker に渡しました」 for a follow-up) and the parent
	 * issue's link.
	 */
	reply: string;
	issue_url: string;
	delegate_all: boolean;
	/** The titles of the materials registered on the issue, in the order given. */
	references: string[];
	/**
	 * Set when the issue was created but the thread could not be recorded for the planner's result, or when other
	 * threads' requests could not be checked.
	 */
	warning: string | null;
}

/** Nothing was filed, because other threads have recent requests on the repo to weigh first. */
export interface ProposePlanHeld {
	filed: false;
	related: RelatedRequest[];
	/** How the model weighs `related` and what it offers the user, always {@link RELATED_NEXT}. */
	next: string;
}

/** The `next` of {@link ProposePlanHeld}. */
export const RELATED_NEXT = [
	"Judge from each entry's title and request text whether the new request is the same work as, overlaps, or",
	"goes against any of `related`. If none does, call propose_plan again now with the same input and",
	"related_checked: true. If one does, name it by its url and offer, as one question, the path that wastes",
	'the least work for its stage: "planning": change it in its own thread (thread_url); "not_started":',
	'amend_issue; "running" or "pull_request_open": a follow-up request that starts once it is merged;',
	'"done", or "filed" with every item "done", "dropped" or "manual": a request for only what is still',
	"missing, handed to the issue worker without the planner, or through the planner when the user wants it",
	'planned; "dropped": ask whether to make it anyway. A request the new one goes against is for the two',
	"requesters to settle first. In a later turn, act on the user's choice: amend_issue, or propose_plan with",
	"related_checked: true and related_issue_urls, adding follow_up: true for a request handed to the issue",
	"worker without the planner. Ask nothing about how to build it; leave what the posts leave open to the",
	"issue worker.",
].join(" ");

/** The issue body of a request made only of attached files, which the planner reads as materials. */
const FILES_ONLY_REQUEST =
	"依頼の内容は、判断材料に足したチャットの添付ファイルにあります。";

/**
 * Builds the conversation tool `propose_plan`, which files the user's request as a parent issue labelled
 * `planning` on the channel's repo, so the planner starts on it, or with `follow_up` labelled for the issue
 * worker (`fileRequest` with mode `plan` or `follow_up`, which decides what is refused and what is reported in
 * `warning`).
 *
 * The issue body is the user's posts as written (the planner reads it as the request); the model only writes
 * the title and says whether everything is left to the agent. A request whose posts have no text but whose files
 * are given is filed with a body that points at them. Only registered users may call it; the parent issue is
 * assigned to their GitHub login.
 *
 * When other threads made requests on the repo recently, it files nothing and returns them with where each
 * stands and {@link RELATED_NEXT}, so the model can tell the user that the work is already planned, under way or
 * done, instead of planning it twice; the model calls it again with `related_checked` when none overlaps or the
 * user chose to go ahead.
 *
 * @param deps `repo` is the channel's repo; `posts` the user's posts that make the request (the turn's, after
 *   their earlier ones in the thread since its latest request); `threadUrl` the thread's permalink for
 *   the issue body; `requests` and `runs` where other threads' requests and the runs on their issues are read;
 *   `now` Unix epoch milliseconds, defaulting to `Date.now`.
 */
export function proposePlanTool(deps: {
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	directory: ThreadDirectory;
	reader: ReferenceReader;
	ledger: ReferenceLedger;
	files: ThreadFileDownloader;
	repo: RepoName;
	threadId: string;
	threadUrl: string;
	posts: readonly string[];
	requests: RequestDirectory;
	runs: IssueRunLookup;
	now?: () => number;
}): ConversationTool<ProposePlanInput, ProposePlanOutput> {
	return {
		name: "propose_plan",
		description: [
			"Start planning the user's request to change the channel's repository. Pass every link and file the user",
			"gives as material for the request.",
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
						"Whether the user explicitly left every decision to the agent.",
				},
				reference_urls: {
					type: "array",
					items: { type: "string" },
					description: "Links to materials for the request.",
				},
				reference_files: {
					type: "array",
					items: { type: "integer" },
					description:
						"The numbers in <files> of the attached files that are material for the request.",
				},
				related_checked: {
					type: "boolean",
					description:
						"Whether the requests an earlier call returned in `related` were already weighed.",
				},
				related_issue_urls: {
					type: "array",
					items: { type: "string" },
					description:
						"The `url` of each request in `related` this one overlaps, builds on or should wait for.",
				},
				follow_up: {
					type: "boolean",
					description:
						"Whether to hand it to the issue worker without the planner, as an addition to the requests in related_issue_urls. Only when the user chose that.",
				},
			},
			required: ["title", "delegate_all"],
			additionalProperties: false,
		},
		async run(input, context) {
			const { locale } = context;
			const words = requestWords(locale);
			const title = typeof input.title === "string" ? input.title.trim() : "";
			if (title === "") {
				throw new ToolError(words.emptyTitle);
			}
			const fileNumbers = referenceFiles(input.reference_files);
			const written = deps.posts
				.map((post) => post.trim())
				.filter((post) => post !== "")
				.join("\n\n");
			const request =
				written === "" && fileNumbers.length > 0 ? FILES_ONLY_REQUEST : written;
			if (request === "") {
				throw new ToolError(words.emptyRequest);
			}
			const actor = await checkRegistered(deps.users, context.user, locale);
			if (!actor.ok) {
				throw new ToolError(actor.reason);
			}
			const delegateAll = input.delegate_all === true;
			const result = await fileRequest(deps, {
				mode: input.follow_up === true ? "follow_up" : "plan",
				title,
				request,
				delegateAll,
				referenceUrls: textList(input.reference_urls),
				referenceFiles: fileNumbers,
				relatedChecked: input.related_checked === true,
				relatedIssueUrls: textList(input.related_issue_urls),
				user: context.user,
				login: actor.user.githubLogin,
				files: context.files,
				locale,
			});
			if (!result.filed) {
				return { filed: false, related: result.related, next: RELATED_NEXT };
			}
			return {
				filed: true,
				reply:
					result.mode === "follow_up"
						? words.handedToWorker(result.issue.url)
						: words.planning(result.issue.url, result.references),
				issue_url: result.issue.url,
				delegate_all: delegateAll,
				references: result.references,
				warning: result.warning,
			};
		},
	};
}

/** Reads `reference_files` as the model sent it and returns the numbers without duplicates, in order. */
function referenceFiles(value: unknown): number[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return [
		...new Set(
			value.filter((number): number is number => Number.isInteger(number)),
		),
	];
}

/** Reads a list of links as the model sent it and returns the non-empty ones, trimmed, without duplicates. */
function textList(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const urls = value
		.filter((url): url is string => typeof url === "string")
		.map((url) => url.trim())
		.filter((url) => url !== "");
	return [...new Set(urls)];
}
