import { channelWords } from "../../channels/messages";
import type { ThreadFileDownloader } from "../../chat/files";
import {
	openFollowUpIssue,
	openParentIssue,
	startPlanner,
} from "../../github/parent-issue";
import type { ThreadStore } from "../../questions/store";
import type {
	ReferenceLedger,
	ReferenceReader,
	ReferenceSnapshot,
} from "../../references/types";
import type {
	GitHubOperations,
	IssueRef,
	IssueRunLookup,
	RepoName,
	ToolContext,
	UserRegistry,
} from "../../types";
import { checkRegistered } from "../../users/access";
import { attachmentSnapshot } from "../attachments";
import { ToolError } from "../errors";
import type { RequestDirectory, ThreadDirectory } from "../thread-directory";
import {
	describeRequest,
	findRelatedRequests,
	type RelatedRequest,
	workSettled,
} from "./related-requests";
import { type RequestWords, requestWords } from "./request-messages";

/**
 * What `request`'s `open` reads of the model's input. `request` is not strict, so any field may be missing; a
 * missing title or request is refused.
 */
export interface RequestOpenInput {
	title?: string;
	/** The decided proposal of the thread, written as the issue body; see {@link REQUEST_DESCRIPTION}. */
	request?: string;
	/** Whether the user left every decision to the agent; missing counts as `false`. */
	delegate_all?: boolean;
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

/** What `request`'s `open` returns to the model. */
export type RequestOpenOutput = RequestOpenFiled | RequestOpenHeld;

/** The request was filed. */
export interface RequestOpenFiled {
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
export interface RequestOpenHeld {
	filed: false;
	related: RelatedRequest[];
	/** How the model weighs `related` and what it offers the user, always {@link RELATED_NEXT}. */
	next: string;
}

/** The `next` of {@link RequestOpenHeld}. */
export const RELATED_NEXT = [
	"Judge from each entry's title and request text whether the new request is the same work as, overlaps, or",
	"goes against any of `related`. If none does, call request again now with operation open, the same input and",
	"related_checked: true. If one does, name it by its url and offer, as one question, the path that wastes",
	'the least work for its stage: "planning": change it in its own thread (thread_url); "not_started":',
	'request with operation change and its url as the target; "running" or "pull_request_open": a follow-up request that starts once it is merged;',
	'"done", or "filed" with every item "done", "dropped" or "manual": a request for only what is still',
	"missing, handed to the issue worker without the planner, or through the planner when the user wants it",
	'planned; "dropped": ask whether to make it anyway. A request the new one goes against is for the two',
	"requesters to settle first. In a later turn, act on the user's choice: request with operation change, or request",
	"with operation open, related_checked: true and related_issue_urls, adding follow_up: true for a request handed to",
	"the issue worker without the planner. Ask nothing about how to build it; leave what the posts leave open to the",
	"issue worker.",
].join(" ");

// GitHub rejects longer issue titles.
const MAX_TITLE_LENGTH = 256;
// Each material is read in full while the user waits for the reply; more than this belongs in a follow-up.
const MAX_REFERENCES = 5;
/**
 * What the model is told to write in `request`. The parent issue is on GitHub, often in a public repo, and the
 * planner cannot open the chat thread, so it has to stand alone and leave out who the customers are.
 *
 * @feature request
 */
export const REQUEST_DESCRIPTION = [
	"The request as the thread decided it, in the user's language, written as the issue body the planner reads",
	"as the request. Write the decided proposal, not what was said: what to build or change and why, the option",
	"the user picked, their answers, and what the files given as material are. Drop the options the user turned",
	"down or passed over and talk unrelated to the request, so the planner does not take them for candidates. The",
	"planner cannot see the thread, so do not point to it; say what it is. Add no way",
	"to build it the user did not ask for; the planner decides that. State how the product works now only as the user",
	"did. Name a feature as <repository_overview> does; when the posts leave unclear which feature or screen they",
	"mean, keep the user's words and say it is unclear. Leave out personal and customer details: names",
	"of people and companies outside the team, email addresses, phone numbers, addresses, and figures that",
	'identify a customer; write their role instead ("a customer", "the person in charge").',
].join(" ");
const ISSUE_URL = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/issues\/(\d+)$/;

/** What {@link openRequestOperation} needs. */
export interface RequestOpenDeps {
	/** The thread's SQLite, where the request is opened. */
	store: ThreadStore;
	github: GitHubOperations;
	users: UserRegistry;
	/** D1's `threads`: where the thread of the new request is recorded. */
	directory: ThreadDirectory;
	/** Reads the materials of `reference_urls` with the caller's permissions. */
	reader: ReferenceReader;
	/** Registers the materials on the parent issue for the planner. */
	ledger: ReferenceLedger;
	/** Downloads the turn's files named in `reference_files`. */
	files: ThreadFileDownloader;
	/** The channel's repo, which the request is filed on; `null` for an unbound channel. */
	repo: RepoName | null;
	/** Why nothing can be filed in this channel (it is bound to no repo), or `null` when it is bound. */
	unbound: string | null;
	threadId: string;
	/** The thread's permalink, put at the end of the issue body for `findRelatedRequests` to send users back to the thread. */
	threadUrl: string;
	/** Where other threads' requests on the repo are read. */
	requests: RequestDirectory;
	/** The runs on other threads' requests' issues. */
	runs: IssueRunLookup;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

/**
 * Files the user's request as a parent issue labelled `planning` on the channel's repo, for `request`'s `open`, so
 * the planner starts on it.
 *
 * The issue body is the decided proposal the model writes in `request` ({@link REQUEST_DESCRIPTION}), not the
 * posts themselves: the planner cannot open the chat thread, so the option the user picked has to be written out
 * and the ones they turned down left out, and the issue may be in a public repo, so customer details are left out of it. The model
 * also writes the title and says whether everything is left to the agent. The request is stored in the
 * thread's SQLite before GitHub is called, so only one request of the thread is planned at a time; if the
 * issue cannot be created it is cancelled again.
 *
 * In a channel bound to no repo nothing can be filed, so it refuses with `deps.unbound` before reading the input.
 *
 * A request takes at most {@link MAX_REFERENCES} materials, links and files together.
 * Materials in `reference_urls` are all read with the caller's permissions before anything is filed, and the
 * turn's files named in `reference_files` downloaded, so an unreadable one stops the request with its reason. A
 * request made only of files is written out like any other. They are then registered on the issue before the
 * `planning` label is added, so the planner's first run reads them. If registering them or adding the label
 * fails, the request is cancelled and the reason names the issue left without the planner.
 *
 * The parent issue is assigned to the requester's registered GitHub login; GitHub skips a login that cannot be
 * assigned in the repo, and a failure to assign does not stop the request but is reported in `warning`.
 *
 * Before filing, it looks for the requests other threads made on the repo recently (`findRelatedRequests`).
 * If there are any, it files nothing and returns them with where each stands, so the model can tell the user
 * that the work is already planned, under way or done, instead of planning it twice; the model calls it again
 * with `related_checked` when none overlaps or the user chose to go ahead. A failure to look them up does not
 * stop the request; it is reported in `warning`.
 *
 * With `follow_up`, the request builds on the requests in `related_issue_urls` and is small enough that the
 * planner would only restate it, so the parent issue is labelled for the issue worker instead
 * (`openFollowUpIssue`) and the request is `filed` at once. It is refused before anything is filed unless
 * `related_checked` is set, at least one request is followed, no material is given (the worker does not read
 * the registered materials), and every followed request has no work waiting or under way (`workSettled`), read
 * again from GitHub so that the user's choice in an earlier turn is not acted on when the work has moved since.
 *
 * In an English thread the parent issue also asks the planner and the issue worker to write what the user reads
 * in English (`openParentIssue`).
 *
 * @param input The fields as the model sent them.
 * @param context The call's user, files and locale.
 * @returns `filed` with the line to post, or, with nothing filed, the related requests to weigh first.
 * @throws {ToolError} As the final answer in an unbound channel, for an unregistered caller, while the thread's
 *   request is being planned or waits for answers, for a followed request that cannot be read or is not settled,
 *   and when the planner could not be started; to the model for an input it can fix (an empty title or request,
 *   too many materials, a related issue outside the repo, a follow-up without related requests or with materials).
 * @feature request
 */
export async function openRequestOperation(
	deps: RequestOpenDeps,
	input: RequestOpenInput,
	context: ToolContext,
): Promise<RequestOpenOutput> {
	const { locale } = context;
	const { repo } = deps;
	// Checked before the input, so that the model is not walked through fixing a request this channel cannot take.
	if (repo === null) {
		throw new ToolError(deps.unbound ?? channelWords(locale).notBound, {
			final: true,
		});
	}
	const words = requestWords(locale);
	const title = typeof input.title === "string" ? input.title.trim() : "";
	if (title === "") {
		throw new ToolError(words.emptyTitle);
	}
	const fileNumbers = referenceFiles(input.reference_files);
	const request = typeof input.request === "string" ? input.request.trim() : "";
	if (request === "") {
		throw new ToolError(words.emptyRequest);
	}
	const actor = await checkRegistered(deps.users, context.user, locale);
	if (!actor.ok) {
		throw new ToolError(actor.reason, { final: true });
	}
	const latest = deps.store.latestRequest();
	// Checked before the related requests are looked up, so that the model is not walked through weighing
	// them for a request this thread cannot take.
	if (latest?.status === "planning" || latest?.status === "waiting") {
		throw new ToolError(words.unfinishedRequest, { final: true });
	}
	const urls = referenceUrls(input.reference_urls);
	if (urls.length + fileNumbers.length > MAX_REFERENCES) {
		throw new ToolError(words.tooManyReferences(MAX_REFERENCES));
	}
	const related = relatedIssueUrls(words, input.related_issue_urls, repo);
	const followUp = input.follow_up === true;
	if (followUp) {
		await checkFollowUp({ github: deps.github, runs: deps.runs, repo }, words, {
			relatedChecked: input.related_checked === true,
			related,
			references: urls.length + fileNumbers.length,
		});
	}
	let warning: string | null = null;
	if (input.related_checked !== true) {
		let found: RelatedRequest[] = [];
		try {
			found = await findRelatedRequests(
				{ directory: deps.requests, github: deps.github, runs: deps.runs },
				{
					repo,
					threadId: deps.threadId,
					now: (deps.now ?? Date.now)(),
				},
			);
		} catch (error) {
			console.error("failed to look for related requests", error);
			warning = words.relatedUnchecked;
		}
		if (found.length > 0) {
			return { filed: false, related: found, next: RELATED_NEXT };
		}
	}
	const snapshots: ReferenceSnapshot[] = [];
	for (const url of urls) {
		snapshots.push(await deps.reader.read(url, context.user));
	}
	for (const number of fileNumbers) {
		snapshots.push(
			await attachmentSnapshot(deps.files, context.files, number, locale),
		);
	}
	const delegateAll = input.delegate_all === true;
	const opened = deps.store.openRequest({
		repo,
		delegateAll,
		requestedBy: context.user,
	});
	if (opened === null) {
		throw new ToolError(words.unfinishedRequest, { final: true });
	}
	let issue: IssueRef;
	try {
		issue = followUp
			? await openFollowUpIssue(deps.github, {
					repo,
					title: truncate(title, MAX_TITLE_LENGTH),
					request,
					threadUrl: deps.threadUrl,
					followed: related,
					locale,
				})
			: await openParentIssue(deps.github, {
					repo,
					title: truncate(title, MAX_TITLE_LENGTH),
					request,
					threadUrl: deps.threadUrl,
					related,
					startPlanner: snapshots.length === 0,
					locale,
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
					{ repo, issueNumber: issue.number },
					snapshot,
				);
				titles.push(stored.title);
			}
			await startPlanner(deps.github, {
				repo,
				issue: issue.number,
			});
		} catch (error) {
			console.error("failed to start the planner on", issue.url, error);
			deps.store.transition(opened.id, "planning", "cancelled");
			throw new ToolError(words.plannerNotStarted(issue.url), {
				final: true,
			});
		}
	}
	try {
		await deps.directory.link({
			threadId: deps.threadId,
			repo,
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
			repo,
			issue: issue.number,
			assignees: [actor.user.githubLogin],
		});
	} catch (error) {
		console.error("failed to assign", issue.url, error);
		const unassigned = words.unassigned(actor.user.githubLogin);
		warning =
			warning === null ? unassigned : words.joinWarnings(warning, unassigned);
	}
	return {
		filed: true,
		reply: followUp
			? words.handedToWorker(issue.url)
			: words.planning(issue.url, titles),
		issue_url: issue.url,
		delegate_all: delegateAll,
		references: titles,
		warning,
	};
}

/**
 * Refuses a follow-up (see {@link openRequestOperation}) unless the related requests were weighed, at least one is
 * followed, no material is given, and every followed request's work is settled on GitHub now.
 *
 * @throws {ToolError} Naming, in `words`' language, what stops it; a followed request that cannot be read stops
 *   it too. `final` for what the followed requests are on GitHub, which the input cannot change.
 */
async function checkFollowUp(
	deps: Pick<RequestOpenDeps, "github" | "runs"> & { repo: RepoName },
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
			throw new ToolError(words.followedUnreadable(url), { final: true });
		}
		if (!workSettled(followed)) {
			throw new ToolError(words.followedUnsettled(url), { final: true });
		}
	}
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

/**
 * Reads `related_issue_urls` as the model sent it (`value`) and returns the issue URLs without duplicates, for the
 * parent issue's 「関連する依頼」. Only `repo`'s issues are taken, since `related` lists only requests on it.
 *
 * @throws {ToolError} If one is not an issue of `repo`, written in `words`' language.
 */
function relatedIssueUrls(
	words: RequestWords,
	value: unknown,
	repo: RepoName,
): string[] {
	const urls = referenceUrls(value);
	for (const url of urls) {
		const match = ISSUE_URL.exec(url);
		if (match === null || match[1].toLowerCase() !== repo.toLowerCase()) {
			throw new ToolError(words.relatedOutsideRepo(repo, url));
		}
	}
	return urls;
}

function truncate(text: string, max: number): string {
	const chars = [...text];
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}
