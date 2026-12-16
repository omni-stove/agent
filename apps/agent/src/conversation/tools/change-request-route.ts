import { WORKER_MODES } from "../../decisions/ci-gate";
import type { Locale } from "../../i18n/locale";
import { pullsWords } from "../../pulls/messages";
import type { ThreadStore } from "../../questions/store";
import type {
	DecisionRecord,
	GitHubOperations,
	IssueThreadLookup,
	RepoName,
	RequestRecord,
} from "../../types";
import { ToolError } from "../errors";
import { checkReplan } from "../request-actions/replan";
import { changeRequestWords } from "./change-request-messages";
import { requestWords } from "./request-messages";
import { issueName, MANUAL_LABEL } from "./request-tree";

/** What {@link routeChangeRequest} reads to tell which step a change goes to. It writes nothing. */
export interface ChangeRequestRouteDeps {
	/** The thread's SQLite, whose latest request is "this thread's request" when the target names none. */
	store: ThreadStore;
	github: GitHubOperations;
	/** Finds the request an issue belongs to (D1's `issue_links`), which tells whether the agent filed it. */
	links: Pick<IssueThreadLookup, "find">;
	/** The thread's decisions not answered yet (`DecisionDesk.open`). */
	decisions: { open(): DecisionRecord[] };
	/** The channel's repo, used when the target names none; `null` for an unbound channel. */
	repo: RepoName | null;
}

/** An issue or pull request, by its repo and number. */
export interface ChangeTarget {
	repo: RepoName;
	number: number;
}

/** A child issue offered to the user when `change_request` cannot tell which one is meant. */
export interface TargetCandidate {
	/** The issue as the thread names it: `#12`, or `owner/name#12` in another repo. */
	name: string;
	number: number;
	title: string;
	state: "open" | "closed";
	url: string;
}

/**
 * Where {@link routeChangeRequest} sends a change.
 *
 * - `answer_decision`: the PR waits for a `stuck-pr` decision; the change is its answer (`DecisionDesk.answer`).
 * - `fix_pull`: `fix-request.yml` changes the open PR (`fixPullRequest`), refused there when the PR is
 *   not of `channelRepo`.
 * - `plan_again`: the thread's request whose parent issue is `parent` is planned again (`replan`).
 * - `amend`: the correction is appended to the body of an issue the worker has not started on (`amendIssue`),
 *   refused there when the issue is not of the channel's repo.
 * - `retry`: the worker runs again on the issue of the thread's request whose parent issue is `parent`
 *   (`retry`).
 *
 * `parent` is `undefined` for the step's default request: the thread's latest one.
 * - `ask_target`: the thread's request has several child issues the worker works on; ask which one is meant.
 * - `refused`: nothing can be done; `reason` is for the user, in the thread's language. `final` is `false` only
 *   when the target as written could not be read, which the model can fix by writing it again.
 */
export type ChangeRequestRoute =
	| { kind: "answer_decision"; decision: DecisionRecord }
	| { kind: "fix_pull"; pull: ChangeTarget; channelRepo: RepoName }
	| { kind: "plan_again"; parent?: number }
	| { kind: "amend"; issue: ChangeTarget }
	| { kind: "retry"; issue: ChangeTarget; parent?: number }
	| { kind: "ask_target"; candidates: TargetCandidate[] }
	| { kind: "refused"; reason: string; final: boolean };

/**
 * Tells, only reading the thread and GitHub, which step a change the user asks for goes to, so that the model
 * never picks it. `target` is a number (`12`, `#12`), `owner/name#12` or a GitHub issue or PR URL; issue and PR
 * numbers are told apart on GitHub. `null` means this thread's latest request.
 *
 * In this order:
 * - An open PR (the one named, or one that will close the child issue named) goes to its open `stuck-pr`
 *   decision when there is one, else to `fix_pull`; any PR of the channel's repo, also one the agent did
 *   not open.
 * - The parent issue of one of the thread's requests, or `null` for its latest request: a request not filed yet,
 *   or filed with only manual children, is planned again; filed with one child the worker works on, that child is
 *   taken as named; with several, `ask_target`. A parent of another thread's request is refused.
 * - A child or manual issue without a worker label (waiting for its "blocked by", or the user's) is amended; one
 *   with a worker label is retried.
 * - An issue the agent did not file, and a closed one, is refused with the words of the step it would go to.
 *   Runs in flight are refused by the steps themselves (`checkRetry`, `checkAmend`, `checkPullRequestFix`).
 *
 * @throws The `GitHubError` of reading GitHub, as is.
 * @feature change_request
 */
export async function routeChangeRequest(
	deps: ChangeRequestRouteDeps,
	input: { target: string | null; locale: Locale },
): Promise<ChangeRequestRoute> {
	const { locale } = input;
	const text = input.target?.trim() ?? "";
	if (text === "") {
		return routeThreadRequest(deps, locale);
	}
	const words = changeRequestWords(locale);
	const parsed = parseTarget(text, deps.repo);
	if (parsed === "unknown") {
		return misread(words.unknownTarget(text));
	}
	if (parsed === "no_repo") {
		return misread(words.unknownTargetRepo);
	}
	const kind = await deps.github.issueOrPullRequest(parsed);
	return kind === "pull_request"
		? routePull(deps, locale, parsed)
		: routeIssue(deps, locale, parsed);
}

/** The steps {@link changeRequest} hands a routed change to; it calls exactly one of them. */
export interface ChangeRequestHandlers<Result> {
	answerDecision(decision: DecisionRecord): Promise<Result>;
	fixPullRequest(pull: ChangeTarget, channelRepo: RepoName): Promise<Result>;
	/** `parent` is the parent issue of the thread's request to plan again; `undefined` for the latest one. */
	planAgain(parent: number | undefined): Promise<Result>;
	amend(issue: ChangeTarget): Promise<Result>;
	/** `parent` is the parent issue of the thread's request `issue` belongs to; `undefined` for the latest one. */
	retry(issue: ChangeTarget, parent: number | undefined): Promise<Result>;
}

/** What {@link changeRequest} came to: the step's result, or the candidates to ask the user about. */
export type ChangeRequestOutcome<Result> =
	| { status: "done"; result: Result }
	| { status: "ask_target"; candidates: TargetCandidate[] };

/**
 * Routes a change with {@link routeChangeRequest} and hands it to the one step it goes to, returning what that
 * step returned. Nothing is called for `ask_target`, whose candidates are returned to be asked about.
 *
 * @throws {ToolError} When the route refuses, with its reason, `final` unless the target could not be read; and
 *   whatever the step throws.
 */
export async function changeRequest<Result>(
	deps: ChangeRequestRouteDeps,
	handlers: ChangeRequestHandlers<Result>,
	input: { target: string | null; locale: Locale },
): Promise<ChangeRequestOutcome<Result>> {
	const route = await routeChangeRequest(deps, input);
	switch (route.kind) {
		case "refused":
			throw new ToolError(route.reason, { final: route.final });
		case "ask_target":
			return { status: "ask_target", candidates: route.candidates };
		case "answer_decision":
			return done(await handlers.answerDecision(route.decision));
		case "fix_pull":
			return done(await handlers.fixPullRequest(route.pull, route.channelRepo));
		case "plan_again":
			return done(await handlers.planAgain(route.parent));
		case "amend":
			return done(await handlers.amend(route.issue));
		case "retry":
			return done(await handlers.retry(route.issue, route.parent));
	}
}

function done<Result>(result: Result): ChangeRequestOutcome<Result> {
	return { status: "done", result };
}

const NAME = "[A-Za-z0-9_.-]+";
const URL_TARGET = new RegExp(
	`^https?://(?:www\\.)?github\\.com/(${NAME}/${NAME})/(?:issues|pull|pulls)/(\\d+)(?:[/?#]\\S*)?$`,
	"i",
);
// A repo must be followed by `#`, or `owner/name12` would read as `owner/name1` and 2.
const REF_TARGET = new RegExp(`^(?:(${NAME}/${NAME})#|#)?(\\d+)$`);

/**
 * Reads a target as the model wrote it. `unknown` for text that names no issue or PR, `no_repo` for a bare number
 * in an unbound channel.
 */
export function parseTarget(
	text: string,
	channelRepo: RepoName | null,
): ChangeTarget | "unknown" | "no_repo" {
	const match = URL_TARGET.exec(text) ?? REF_TARGET.exec(text);
	if (match === null) {
		return "unknown";
	}
	const number = Number(match[2]);
	if (!Number.isSafeInteger(number) || number < 1) {
		return "unknown";
	}
	const repo = (match[1] as RepoName | undefined) ?? channelRepo;
	return repo === null ? "no_repo" : { repo, number };
}

async function routePull(
	deps: ChangeRequestRouteDeps,
	locale: Locale,
	pull: ChangeTarget,
): Promise<ChangeRequestRoute> {
	const decision = deps.decisions
		.open()
		.find(
			(open) =>
				open.origin === "stuck-pr" &&
				open.answer === null &&
				open.prNumber === pull.number &&
				sameName(open.repo, pull.repo),
		);
	if (decision === undefined) {
		if (deps.repo === null) {
			return refused(
				changeRequestWords(locale).pullWithoutChannelRepo(
					`${pull.repo}#${pull.number}`,
				),
			);
		}
		return { kind: "fix_pull", pull, channelRepo: deps.repo };
	}
	// The answer is recorded before it is written to GitHub, so a closed PR is refused before that.
	const open = await deps.github.getOpenPullRequest({
		repo: pull.repo,
		pull: pull.number,
	});
	if (open === null) {
		return refused(pullsWords(locale).closed(`PR #${pull.number}`));
	}
	return { kind: "answer_decision", decision };
}

async function routeIssue(
	deps: ChangeRequestRouteDeps,
	locale: Locale,
	issue: ChangeTarget,
): Promise<ChangeRequestRoute> {
	const words = requestWords(locale);
	const link = await deps.links.find({
		repo: issue.repo,
		issueNumber: issue.number,
	});
	if (link === null) {
		return refused(words.notFiledByAgent(`${issue.repo}#${issue.number}`));
	}
	if (link.kind !== "parent") {
		return routeWorkIssue(deps, locale, {
			repo: link.repo,
			number: link.issueNumber,
		});
	}
	const request = deps.store.requestForIssueNumber(link.issueNumber);
	if (request === null || !sameName(request.repo, link.repo)) {
		return refused(words.amendParent(`${link.repo}#${link.issueNumber}`));
	}
	return routeThreadRequest(deps, locale, request);
}

/** Routes a change to `named`, one of the thread's requests, or to the thread's latest request when omitted. */
async function routeThreadRequest(
	deps: ChangeRequestRouteDeps,
	locale: Locale,
	named?: RequestRecord,
): Promise<ChangeRequestRoute> {
	const request = named ?? deps.store.latestRequest();
	const requestParent = named?.issueNumber ?? undefined;
	if (
		request === null ||
		request.status !== "filed" ||
		request.issueNumber === null
	) {
		const checked = await checkReplan(deps, locale, requestParent);
		return checked.ok
			? { kind: "plan_again", parent: requestParent }
			: refused(checked.reason);
	}
	const ref = { repo: request.repo, issue: request.issueNumber };
	const [parent, children] = await Promise.all([
		deps.github.getIssue(ref),
		deps.github.listSubIssues(ref),
	]);
	if (parent.state === "closed") {
		return refused(requestWords(locale).replanParentClosed(parent.url));
	}
	if (children.length === 0) {
		// A plan without children has the worker label put on the parent itself, which is then the issue worked on.
		return workerLabel(parent.labels) === undefined
			? { kind: "plan_again", parent: requestParent }
			: routeWorkIssue(
					deps,
					locale,
					{ repo: request.repo, number: request.issueNumber },
					requestParent,
				);
	}
	const worked = children.filter(
		(child) => !child.labels.some((label) => sameName(label, MANUAL_LABEL)),
	);
	const [only, ...others] = worked;
	if (only === undefined) {
		return { kind: "plan_again", parent: requestParent };
	}
	if (others.length === 0) {
		return routeWorkIssue(
			deps,
			locale,
			{ repo: only.repo, number: only.number },
			requestParent,
		);
	}
	return {
		kind: "ask_target",
		candidates: children.map((child) => ({
			name: issueName(request.repo, child),
			number: child.number,
			title: child.title,
			state: child.state,
			url: child.url,
		})),
	};
}

async function routeWorkIssue(
	deps: ChangeRequestRouteDeps,
	locale: Locale,
	issue: ChangeTarget,
	parent?: number,
): Promise<ChangeRequestRoute> {
	const words = requestWords(locale);
	const ref = { repo: issue.repo, issue: issue.number };
	const [state, pulls] = await Promise.all([
		deps.github.getIssue(ref),
		deps.github.listOpenPullRequestsClosing(ref),
	]);
	const channelRepo = deps.repo;
	const pull =
		pulls.find(
			(open) => channelRepo !== null && sameName(open.repo, channelRepo),
		) ?? pulls[0];
	if (pull !== undefined) {
		return routePull(deps, locale, { repo: pull.repo, number: pull.number });
	}
	const label = workerLabel(state.labels);
	if (state.state === "closed") {
		return refused(
			label === undefined
				? words.amendClosed(`${issue.repo}#${issue.number}`)
				: words.retryClosed(issueName(channelRepo ?? issue.repo, issue)),
		);
	}
	return label === undefined
		? { kind: "amend", issue }
		: { kind: "retry", issue, parent };
}

function workerLabel(labels: readonly string[]): string | undefined {
	return labels.find((label) =>
		WORKER_MODES.some((mode) => sameName(mode, label)),
	);
}

function refused(reason: string): ChangeRequestRoute {
	return { kind: "refused", reason, final: true };
}

function misread(reason: string): ChangeRequestRoute {
	return { kind: "refused", reason, final: false };
}

// GitHub treats label and repo names case-insensitively.
function sameName(a: string, b: string): boolean {
	return a.toLowerCase() === b.toLowerCase();
}
