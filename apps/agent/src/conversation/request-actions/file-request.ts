import {
	openFollowUpIssue,
	openParentIssue,
	startPlanner,
} from "../../github/parent-issue";
import type { Locale } from "../../i18n/locale";
import type { ThreadStore } from "../../questions/store";
import type {
	ReferenceLedger,
	ReferenceReader,
	ReferenceSnapshot,
} from "../../references/types";
import type {
	ChatUser,
	GitHubOperations,
	IssueRef,
	IssueRunLookup,
	RepoName,
	ThreadFile,
} from "../../types";
import { attachmentSnapshot } from "../attachments";
import { ToolError } from "../errors";
import type { RequestDirectory, ThreadDirectory } from "../thread-directory";
import type { ThreadFileDownloader } from "../tools/create-freee-expense";
import { fileIssueWords } from "../tools/file-issue-messages";
import {
	describeRequest,
	findRelatedRequests,
	type RelatedRequest,
	workSettled,
} from "../tools/related-requests";
import { type RequestWords, requestWords } from "../tools/request-messages";

/**
 * How far the agent takes a request on its own once it is filed:
 *
 * - `plan`: the parent issue is labelled `planning`, so the planner starts on it.
 * - `follow_up`: the parent issue is labelled for the issue worker, without the planner, as an addition to the
 *   requests it follows.
 * - `none`: the issue is filed without labels, so neither the planner nor the issue worker starts.
 */
export type FileMode = "plan" | "follow_up" | "none";

/** What {@link fileRequest} needs of the thread and the channel. */
export interface FileRequestDeps {
	store: ThreadStore;
	github: GitHubOperations;
	directory: ThreadDirectory;
	reader: ReferenceReader;
	ledger: ReferenceLedger;
	files: ThreadFileDownloader;
	/** The channel's repo. */
	repo: RepoName;
	threadId: string;
	/** The thread's permalink, for the issue body. */
	threadUrl: string;
	/** Where other threads' requests are read. */
	requests: RequestDirectory;
	/** The runs on other threads' issues. */
	runs: IssueRunLookup;
	/** Unix epoch milliseconds, defaulting to `Date.now`. */
	now?: () => number;
}

/** The input of {@link fileRequest} for a request the planner or the issue worker takes on. */
export interface PlannedRequestInput {
	mode: "plan" | "follow_up";
	/** The issue title, already trimmed and not empty; it is cut to GitHub's limit. */
	title: string;
	/** The issue body: what the user asked, as written. */
	request: string;
	/** Whether the user left every decision to the agent. */
	delegateAll: boolean;
	/** Links to materials for the planner, without duplicates. */
	referenceUrls: readonly string[];
	/** The numbers (from 1) of the turn's `files` to give the planner, without duplicates. */
	referenceFiles: readonly number[];
	/** Whether the related requests a previous call returned were already weighed. */
	relatedChecked: boolean;
	/** The parent issues of the requests the new one overlaps or follows, without duplicates. */
	relatedIssueUrls: readonly string[];
	/** Who asked; the materials are read with their permissions. */
	user: ChatUser;
	/** The registered GitHub login of who asked, whom the parent issue is assigned to. */
	login: string;
	/** The turn's files. */
	files: readonly ThreadFile[];
	/** The thread's language. */
	locale: Locale;
}

/**
 * Records a request filed with {@link FileMode} `none` in the thread, so that it can be followed up later.
 *
 * Called once the issue exists; a thrown error is passed on, with the issue left filed.
 */
export type HoldRequest = (issue: IssueRef) => void | Promise<void>;

/** The input of {@link fileRequest} and {@link fileUnplannedIssue} for a request filed without labels. */
export interface UnplannedRequestInput {
	mode: "none";
	/** The issue title, already trimmed and not empty; it is cut to GitHub's limit. */
	title: string;
	/** The issue body before the footer with the thread's link and who asked. */
	request: string;
	/** The registered GitHub login of who asked, written into the footer. */
	login: string;
	/** The thread's language, which the footer is written in. */
	locale: Locale;
	/** Records the request in the thread; omitted, nothing is recorded. */
	hold?: HoldRequest;
}

/** The input of {@link fileRequest}. */
export type FileRequestInput = PlannedRequestInput | UnplannedRequestInput;

/** What {@link fileRequest} did. */
export type FileRequestResult = FiledRequest | RelatedFirst;

/** The request was filed. */
export interface FiledRequest {
	filed: true;
	mode: FileMode;
	issue: IssueRef;
	/** The titles of the materials registered on the issue, in the order given. */
	references: string[];
	/**
	 * Set when the issue was created but the thread could not be recorded for the planner's result, the issue
	 * could not be assigned, or other threads' requests could not be checked.
	 */
	warning: string | null;
}

/** Nothing was filed, because other threads have recent requests on the repo to weigh first. */
export interface RelatedFirst {
	filed: false;
	related: RelatedRequest[];
}

// GitHub rejects longer issue titles.
const MAX_TITLE_LENGTH = 256;
// Each material is read in full while the user waits for the reply; more than this belongs in a follow-up.
export const MAX_REFERENCES = 5;
const ISSUE_URL = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/issues\/(\d+)$/;

/**
 * Files the user's request on the channel's repo and takes it as far as `input.mode` says.
 *
 * With `plan` or `follow_up`, the request is opened in the thread's SQLite before GitHub is called, so only one
 * request of the thread is planned at a time; if the issue cannot be created it is cancelled again. It is
 * refused while the thread's latest request is `planning` or `waiting`, with more than {@link MAX_REFERENCES}
 * materials, or with a related issue outside the repo. Materials are all read with the user's permissions before
 * anything is filed, and registered on the issue before the planner is started, so its first run reads them; if
 * that fails the request is cancelled and the reason names the issue left without the planner.
 *
 * Unless `relatedChecked`, the requests other threads made on the repo recently are looked up first; if there
 * are any, nothing is filed and they are returned, so the caller can weigh them with the user. A failure to look
 * them up does not stop the request; it is reported in `warning`.
 *
 * `follow_up` is refused unless `relatedChecked` is set, at least one request is followed, no material is
 * given (the worker does not read the registered materials), and every followed request has no work waiting or
 * under way, read again from GitHub so that a choice made in an earlier turn is not acted on when the work has
 * moved since.
 *
 * After filing, the thread is linked to the issue for the planner's result and the issue assigned to `login`;
 * a failure of either does not stop the request but is reported in `warning`.
 *
 * With `none`, it is {@link fileUnplannedIssue}.
 *
 * @param deps With `none`, only the GitHub client, the channel's repo and the thread's permalink are used.
 * @throws {ToolError} With the reason in the thread's language, when the request is refused or cannot be filed.
 */
export function fileRequest(
	deps: UnplannedIssueDeps,
	input: UnplannedRequestInput,
): Promise<FiledRequest>;
export function fileRequest(
	deps: FileRequestDeps,
	input: FileRequestInput,
): Promise<FileRequestResult>;
export async function fileRequest(
	deps: UnplannedIssueDeps | FileRequestDeps,
	input: FileRequestInput,
): Promise<FileRequestResult> {
	if (input.mode === "none") {
		const issue = await fileUnplannedIssue(
			{ github: deps.github, repo: deps.repo, threadUrl: deps.threadUrl },
			input,
		);
		return { filed: true, mode: "none", issue, references: [], warning: null };
	}
	return filePlannedRequest(deps as FileRequestDeps, input);
}

/** What {@link fileUnplannedIssue} needs: the GitHub client, the channel's repo and the thread's permalink. */
export type UnplannedIssueDeps = Pick<
	FileRequestDeps,
	"github" | "repo" | "threadUrl"
>;

/**
 * Files a request as an issue without labels, so neither the planner nor the issue worker starts on it. The
 * body is `request` with a footer of the thread's link and who asked ({@link unplannedIssueBody}). The request
 * is recorded in the thread only through `input.hold`.
 *
 * @returns The created issue.
 * @throws The `GitHubError` of a refused `createIssue`, as is.
 */
export async function fileUnplannedIssue(
	deps: UnplannedIssueDeps,
	input: Omit<UnplannedRequestInput, "mode">,
): Promise<IssueRef> {
	const issue = await deps.github.createIssue({
		repo: deps.repo,
		title: truncate(input.title, MAX_TITLE_LENGTH),
		body: unplannedIssueBody(
			input.request,
			deps.threadUrl,
			input.login,
			input.locale,
		),
		labels: [],
	});
	await input.hold?.(issue);
	return issue;
}

/**
 * Appends to the body of an issue filed with {@link FileMode} `none` a section with the thread's link and who
 * asked.
 *
 * @param login The GitHub login of who asked, written without `@` so that filing does not notify them.
 */
export function unplannedIssueBody(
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

async function filePlannedRequest(
	deps: FileRequestDeps,
	input: PlannedRequestInput,
): Promise<FileRequestResult> {
	const words = requestWords(input.locale);
	const latest = deps.store.latestRequest();
	// Checked before the related requests are looked up, so that the user is not walked through weighing them
	// for a request this thread cannot take.
	if (latest?.status === "planning" || latest?.status === "waiting") {
		throw new ToolError(words.unfinishedRequest);
	}
	const materials = input.referenceUrls.length + input.referenceFiles.length;
	if (materials > MAX_REFERENCES) {
		throw new ToolError(words.tooManyReferences(MAX_REFERENCES));
	}
	const related = relatedIssueUrls(words, input.relatedIssueUrls, deps.repo);
	const followUp = input.mode === "follow_up";
	if (followUp) {
		await checkFollowUp(deps, words, {
			relatedChecked: input.relatedChecked,
			related,
			references: materials,
		});
	}
	let warning: string | null = null;
	if (!input.relatedChecked) {
		let found: RelatedRequest[] = [];
		try {
			found = await findRelatedRequests(
				{ directory: deps.requests, github: deps.github, runs: deps.runs },
				{
					repo: deps.repo,
					threadId: deps.threadId,
					now: (deps.now ?? Date.now)(),
				},
			);
		} catch (error) {
			console.error("failed to look for related requests", error);
			warning = words.relatedUnchecked;
		}
		if (found.length > 0) {
			return { filed: false, related: found };
		}
	}
	const snapshots: ReferenceSnapshot[] = [];
	for (const url of input.referenceUrls) {
		snapshots.push(await deps.reader.read(url, input.user));
	}
	for (const number of input.referenceFiles) {
		snapshots.push(
			await attachmentSnapshot(deps.files, input.files, number, input.locale),
		);
	}
	const opened = deps.store.openRequest({
		repo: deps.repo,
		delegateAll: input.delegateAll,
		requestedBy: input.user,
	});
	if (opened === null) {
		throw new ToolError(words.unfinishedRequest);
	}
	const title = truncate(input.title, MAX_TITLE_LENGTH);
	let issue: IssueRef;
	try {
		issue = followUp
			? await openFollowUpIssue(deps.github, {
					repo: deps.repo,
					title,
					request: input.request,
					threadUrl: deps.threadUrl,
					followed: related,
					locale: input.locale,
				})
			: await openParentIssue(deps.github, {
					repo: deps.repo,
					title,
					request: input.request,
					threadUrl: deps.threadUrl,
					related,
					startPlanner: snapshots.length === 0,
					locale: input.locale,
				});
	} catch (error) {
		deps.store.transition(opened.id, "planning", "cancelled");
		throw error;
	}
	deps.store.attachIssue(opened.id, issue.number);
	if (followUp) {
		deps.store.transition(opened.id, "planning", "filed");
	}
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
			throw new ToolError(words.plannerNotStarted(issue.url));
		}
	}
	try {
		await deps.directory.link({
			threadId: deps.threadId,
			repo: deps.repo,
			issueNumber: issue.number,
		});
	} catch (error) {
		console.error("failed to record the thread of", issue.url, error);
		const unlinked = followUp ? words.unlinkedFollowUp : words.unlinkedPlan;
		warning =
			warning === null ? unlinked : words.joinWarnings(warning, unlinked);
	}
	// Not passed to createIssue: GitHub refuses to create an issue whose assignee cannot be assigned in the
	// repo, which would lose the request over who it is assigned to.
	try {
		await deps.github.addAssignees({
			repo: deps.repo,
			issue: issue.number,
			assignees: [input.login],
		});
	} catch (error) {
		console.error("failed to assign", issue.url, error);
		const unassigned = words.unassigned(input.login);
		warning =
			warning === null ? unassigned : words.joinWarnings(warning, unassigned);
	}
	return {
		filed: true,
		mode: input.mode,
		issue,
		references: titles,
		warning,
	};
}

/**
 * Refuses a follow-up (see {@link fileRequest}) unless the related requests were weighed, at least one is
 * followed, no material is given, and every followed request's work is settled on GitHub now.
 *
 * @throws {ToolError} Naming, in `words`' language, what stops it; a followed request that cannot be read stops
 *   it too.
 */
async function checkFollowUp(
	deps: Pick<FileRequestDeps, "github" | "runs" | "repo">,
	words: RequestWords,
	input: {
		relatedChecked: boolean;
		related: readonly string[];
		references: number;
	},
): Promise<void> {
	if (!input.relatedChecked || input.related.length === 0) {
		throw new ToolError(words.followUpWithoutRelated);
	}
	if (input.references > 0) {
		throw new ToolError(words.followUpWithMaterials);
	}
	for (const url of input.related) {
		const issueNumber = Number(ISSUE_URL.exec(url)?.[2]);
		let followed: RelatedRequest;
		try {
			followed = await describeRequest(deps, deps.repo, issueNumber);
		} catch (error) {
			console.error("failed to read the followed request", url, error);
			throw new ToolError(words.followedUnreadable(url));
		}
		if (!workSettled(followed)) {
			throw new ToolError(words.followedUnsettled(url));
		}
	}
}

/**
 * Returns `urls` as given, for the parent issue's 「関連する依頼」, when each is an issue of `repo`; the related
 * requests are only looked up on it.
 *
 * @throws {ToolError} If one is not an issue of `repo`, written in `words`' language.
 */
function relatedIssueUrls(
	words: RequestWords,
	urls: readonly string[],
	repo: RepoName,
): string[] {
	for (const url of urls) {
		const match = ISSUE_URL.exec(url);
		if (match === null || match[1].toLowerCase() !== repo.toLowerCase()) {
			throw new ToolError(words.relatedOutsideRepo(repo, url));
		}
	}
	return [...urls];
}

function truncate(text: string, max: number): string {
	const chars = [...text];
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
