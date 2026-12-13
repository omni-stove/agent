import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
	migrateThreadSchema,
	type SqlRun,
	type SqlValue,
} from "../agents/thread-schema";
import { GitHubError } from "../github/errors";
import type { Locale } from "../i18n/locale";
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import type {
	ChatUser,
	GitHubOperations,
	IssueRef,
	IssueState,
	MergedPullRequest,
	MergedPullRequestRef,
	OpenPullRequest,
	PlannerQuestion,
	PullRequestRef,
	RegisteredUser,
	RequestStatus,
	UserRegistry,
	WorkflowRunState,
} from "../types";
import { QuestionDesk } from "./desk";
import { ThreadStore } from "./store";

/** A thread database over node:sqlite, migrated to the latest schema. */
export function threadDatabase(): SqlRun {
	const db = new DatabaseSync(":memory:");
	const run: SqlRun = (query, ...bindings) => {
		const params = bindings.map(
			(value: SqlValue): SQLInputValue =>
				value instanceof ArrayBuffer ? new Uint8Array(value) : value,
		);
		return db.prepare(query).all(...params) as Record<string, SqlValue>[];
	};
	migrateThreadSchema(run);
	return run;
}

/** Inserts a request on `omni-stove/agent` #42 and returns its ID. */
export function insertRequest(
	run: SqlRun,
	status: RequestStatus = "planning",
): number {
	const [row] = run(
		"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES ('omni-stove/agent', 42, ?, 'slack', 'U1', 0, 0) RETURNING id",
		status,
	);
	return Number(row?.id);
}

export const alice: ChatUser = { platform: "slack", userId: "U1" };
export const bob: ChatUser = { platform: "slack", userId: "U2" };
export const mallory: ChatUser = { platform: "slack", userId: "U9" };

/** A registry where only alice (`alice-gh`) and bob (`bob-gh`) are registered. */
export function fakeUsers(): UserRegistry {
	const logins = new Map([
		["U1", "alice-gh"],
		["U2", "bob-gh"],
	]);
	return {
		async find(user) {
			const login = logins.get(user.userId);
			if (login === undefined) {
				return null;
			}
			const registered: RegisteredUser = {
				...user,
				githubLogin: login,
				registeredBy: null,
				createdAt: 0,
			};
			return registered;
		},
		async findByGitHubLogins(input) {
			const wanted = new Set(
				input.githubLogins.map((login) => login.toLowerCase()),
			);
			return [...logins]
				.filter(([, login]) => wanted.has(login.toLowerCase()))
				.map(([userId, login]) => ({
					platform: input.platform,
					userId,
					githubLogin: login,
					registeredBy: null,
					createdAt: 0,
				}));
		},
		async register() {
			throw new Error("not used in these tests");
		},
		async unregister() {
			throw new Error("not used in these tests");
		},
	};
}

/** A workflow run held by {@link fakeGitHubOperations}; `runAttempt` defaults to 1. */
interface HeldRun extends Pick<WorkflowRunState, "status" | "conclusion"> {
	runAttempt?: number;
}

/** An issue held by {@link fakeGitHubOperations}; `body` defaults to `""` and `title` to `Issue <number>`. */
interface HeldIssue
	extends Pick<IssueState, "state" | "closeReason" | "labels"> {
	body?: string;
	title?: string;
}

/** One call the fake GitHub received: the method name and its input. */
export type GitHubCall = { method: keyof GitHubOperations; input: unknown };

/**
 * {@link GitHubOperations} that records every call. `failComment` makes the next `commentOnIssue` calls throw
 * a {@link GitHubError} (one per entry, popped in order).
 *
 * `issueOrPullRequest` answers `pull_request` for a number in `pulls` or `repoPulls`, else `issue` for one in
 * `issues`, else throws a 404 {@link GitHubError}.
 * `getIssue`, `updateIssueBody`, `getWorkflowRun` and `listClosingIssues` answer from `issues` (keyed
 * `owner/name#number`), `runs` (keyed `owner/name/runId`) and `pulls` (keyed `owner/name#number`, holding the
 * closing issues), which tests fill; others throw a 404 {@link GitHubError}. `listSubIssues` and
 * `removeSubIssue` work on `subIssues` (keyed by the parent's `owner/name#number`, holding its sub-issues in
 * order, each of which must be in `issues`; a sub-issue's `id` is its number), and throw a 404 for a parent not
 * in `issues` or a sub-issue not attached to it. `listBlockedBy` answers from `blockedBy` (keyed by the waiting
 * issue's `owner/name#number`, holding its blockers, each of which must be in `issues`) and
 * `listOpenPullRequestsClosing` from `openPulls` (keyed by the issue's `owner/name#number`); both throw a 404 for
 * an issue not in `issues`. `listMergedPullRequestsClosing` answers from `mergedPulls` (keyed by the issue's
 * `owner/name#number`, holding each merged pull request with its `mergedAt`), and with an empty list for an
 * issue not in it. `closeIssue` closes the held issue, if there is one. `pullRequestsOfCommit` answers
 * from `commitPulls` (keyed `owner/name@sha`, holding the open pull requests whose head is that commit), and
 * with an empty list for a commit not in it. `requestFix` only records the call.
 * `listOpenPullRequests` and `getOpenPullRequest` answer from `repoPulls` (keyed by `owner/name`, in GitHub's
 * order), and `getOpenPullRequest` with `null` for a PR not in it. `listMergedPullRequests` answers with the pull
 * requests of `repoMerged` (keyed by `owner/name`) merged within the window, earliest first.
 * `readFile` answers from `files` (keyed `owner/name:path`, holding the text; the blob SHA is `blob:<path>`), and
 * with `null` for a path not in it. `createBranch`, `commitFile` and `createPullRequest` only record the call and
 * answer as if GitHub took it (PR numbers from 101). `dispatchWorkflow` answers `no_workflow` for a workflow in
 * `missingWorkflows` (keyed `owner/name/file`), else `dispatched`.
 */
export function fakeGitHubOperations() {
	const calls: GitHubCall[] = [];
	const failComment: GitHubError[] = [];
	const issues = new Map<string, HeldIssue>();
	const subIssues = new Map<string, Pick<IssueRef, "repo" | "number">[]>();
	const blockedBy = new Map<string, Pick<IssueRef, "repo" | "number">[]>();
	const runs = new Map<string, HeldRun>();
	const pulls = new Map<string, Pick<IssueRef, "repo" | "number">[]>();
	const openPulls = new Map<
		string,
		Pick<PullRequestRef, "repo" | "number">[]
	>();
	const commitPulls = new Map<
		string,
		Pick<PullRequestRef, "repo" | "number">[]
	>();
	const mergedPulls = new Map<
		string,
		Pick<MergedPullRequestRef, "repo" | "number" | "mergedAt">[]
	>();
	const repoPulls = new Map<string, OpenPullRequest[]>();
	const repoMerged = new Map<string, MergedPullRequest[]>();
	const files = new Map<string, string>();
	const missingWorkflows = new Set<string>();
	let openedPulls = 0;
	const held = (ref: Pick<IssueRef, "repo" | "number">): HeldIssue => {
		const issue = issues.get(`${ref.repo}#${ref.number}`);
		if (issue === undefined) {
			throw new Error(
				`fakeGitHubOperations: ${ref.repo}#${ref.number} is not in issues`,
			);
		}
		return issue;
	};
	const github: GitHubOperations = {
		async createIssue(input) {
			calls.push({ method: "createIssue", input });
			return { repo: input.repo, number: 1, url: "https://github.com/x/y/1" };
		},
		async commentOnIssue(input) {
			calls.push({ method: "commentOnIssue", input });
			const failure = failComment.shift();
			if (failure !== undefined) {
				throw failure;
			}
			return {
				url: `https://github.com/${input.repo}/issues/${input.issue}#issuecomment-1`,
			};
		},
		async addLabels(input) {
			calls.push({ method: "addLabels", input });
		},
		async addAssignees(input) {
			calls.push({ method: "addAssignees", input });
		},
		async removeLabel(input) {
			calls.push({ method: "removeLabel", input });
		},
		async getWorkflowRun(input) {
			calls.push({ method: "getWorkflowRun", input });
			const run = runs.get(`${input.repo}/${input.runId}`);
			if (run === undefined) {
				throw notFound(`run ${input.runId} の状態の取得`);
			}
			return {
				repo: input.repo,
				runId: input.runId,
				runAttempt: 1,
				...run,
				url: `https://github.com/${input.repo}/actions/runs/${input.runId}`,
			};
		},
		async getIssue(input) {
			calls.push({ method: "getIssue", input });
			const issue = issues.get(`${input.repo}#${input.issue}`);
			if (issue === undefined) {
				throw notFound(`#${input.issue} の状態の取得`);
			}
			return {
				repo: input.repo,
				number: input.issue,
				title: issue.title ?? `Issue ${input.issue}`,
				state: issue.state,
				closeReason: issue.closeReason,
				labels: [...issue.labels],
				body: issue.body ?? "",
				url: `https://github.com/${input.repo}/issues/${input.issue}`,
			};
		},
		async issueOrPullRequest(input) {
			calls.push({ method: "issueOrPullRequest", input });
			const key = `${input.repo}#${input.number}`;
			if (
				pulls.has(key) ||
				(repoPulls.get(input.repo) ?? []).some(
					(pull) => pull.number === input.number,
				)
			) {
				return "pull_request";
			}
			if (issues.has(key)) {
				return "issue";
			}
			throw notFound(`#${input.number} の状態の取得`);
		},
		async updateIssueBody(input) {
			calls.push({ method: "updateIssueBody", input });
			const issue = issues.get(`${input.repo}#${input.issue}`);
			if (issue === undefined) {
				throw notFound(`#${input.issue} の本文の更新`);
			}
			issue.body = input.body;
		},
		async listSubIssues(input) {
			calls.push({ method: "listSubIssues", input });
			const parent = `${input.repo}#${input.issue}`;
			if (!issues.has(parent)) {
				throw notFound(`#${input.issue} の sub-issue の取得`);
			}
			return (subIssues.get(parent) ?? []).map((ref) => {
				const issue = held(ref);
				return {
					...ref,
					id: ref.number,
					title: issue.title ?? `Issue ${ref.number}`,
					state: issue.state,
					closeReason: issue.state === "closed" ? issue.closeReason : null,
					labels: [...issue.labels],
					url: `https://github.com/${ref.repo}/issues/${ref.number}`,
				};
			});
		},
		async listBlockedBy(input) {
			calls.push({ method: "listBlockedBy", input });
			const waiting = `${input.repo}#${input.issue}`;
			if (!issues.has(waiting)) {
				throw notFound(`#${input.issue} が待っている Issue の取得`);
			}
			return (blockedBy.get(waiting) ?? []).map((ref) => ({
				...ref,
				state: held(ref).state,
				url: `https://github.com/${ref.repo}/issues/${ref.number}`,
			}));
		},
		async listOpenPullRequestsClosing(input) {
			calls.push({ method: "listOpenPullRequestsClosing", input });
			const issue = `${input.repo}#${input.issue}`;
			if (!issues.has(issue)) {
				throw notFound(`#${input.issue} を閉じる PR の取得`);
			}
			return (openPulls.get(issue) ?? []).map((ref) => ({
				...ref,
				url: `https://github.com/${ref.repo}/pull/${ref.number}`,
			}));
		},
		async listMergedPullRequestsClosing(input) {
			calls.push({ method: "listMergedPullRequestsClosing", input });
			return (mergedPulls.get(`${input.repo}#${input.issue}`) ?? []).map(
				(ref) => ({
					...ref,
					url: `https://github.com/${ref.repo}/pull/${ref.number}`,
				}),
			);
		},
		async removeSubIssue(input) {
			calls.push({ method: "removeSubIssue", input });
			const parent = `${input.repo}#${input.issue}`;
			const children = subIssues.get(parent) ?? [];
			const index = children.findIndex(
				(ref) =>
					ref.repo === input.subIssue.repo && ref.number === input.subIssue.id,
			);
			if (!issues.has(parent) || index === -1) {
				throw notFound(
					`#${input.issue} からの sub-issue #${input.subIssue.number} の取り外し`,
				);
			}
			children.splice(index, 1);
		},
		async closeIssue(input) {
			calls.push({ method: "closeIssue", input });
			const issue = issues.get(`${input.repo}#${input.issue}`);
			if (issue !== undefined) {
				issue.state = "closed";
				issue.closeReason = input.reason ?? "completed";
			}
		},
		async listClosingIssues(input) {
			calls.push({ method: "listClosingIssues", input });
			const closing = pulls.get(`${input.repo}#${input.pull}`);
			if (closing === undefined) {
				throw notFound(`PR #${input.pull} が閉じる Issue の取得`);
			}
			return closing.map((ref) => ({
				...ref,
				url: `https://github.com/${ref.repo}/issues/${ref.number}`,
			}));
		},
		async pullRequestsOfCommit(repo, sha) {
			calls.push({ method: "pullRequestsOfCommit", input: { repo, sha } });
			return (commitPulls.get(`${repo}@${sha}`) ?? []).map((ref) => ({
				...ref,
				url: `https://github.com/${ref.repo}/pull/${ref.number}`,
			}));
		},
		async requestFix(input) {
			calls.push({ method: "requestFix", input });
		},
		async listOpenPullRequests(input) {
			calls.push({ method: "listOpenPullRequests", input });
			const all = repoPulls.get(input.repo) ?? [];
			return { pulls: all.slice(0, input.limit), totalCount: all.length };
		},
		async getOpenPullRequest(input) {
			calls.push({ method: "getOpenPullRequest", input });
			return (
				(repoPulls.get(input.repo) ?? []).find(
					(pull) => pull.number === input.pull,
				) ?? null
			);
		},
		async listMergedPullRequests(input) {
			calls.push({ method: "listMergedPullRequests", input });
			const all = (repoMerged.get(input.repo) ?? [])
				.filter(
					(pull) => pull.mergedAt >= input.since && pull.mergedAt < input.until,
				)
				.sort((a, b) => a.mergedAt - b.mergedAt);
			return { pulls: all.slice(0, input.limit), totalCount: all.length };
		},
		async readFile(input) {
			calls.push({ method: "readFile", input });
			const content = files.get(`${input.repo}:${input.path}`);
			return content === undefined
				? null
				: { path: input.path, content, sha: `blob:${input.path}` };
		},
		async createBranch(input) {
			calls.push({ method: "createBranch", input });
			return { base: "main", sha: "c0" };
		},
		async commitFile(input) {
			calls.push({ method: "commitFile", input });
			return { commitSha: "c1", blobSha: `blob:${input.path}:1` };
		},
		async createPullRequest(input) {
			calls.push({ method: "createPullRequest", input });
			openedPulls += 1;
			const number = 100 + openedPulls;
			return {
				repo: input.repo,
				number,
				url: `https://github.com/${input.repo}/pull/${number}`,
			};
		},
		async dispatchWorkflow(input) {
			calls.push({ method: "dispatchWorkflow", input });
			return missingWorkflows.has(`${input.repo}/${input.workflow}`)
				? "no_workflow"
				: "dispatched";
		},
	};
	return {
		files,
		missingWorkflows,
		github,
		calls,
		failComment,
		issues,
		subIssues,
		blockedBy,
		runs,
		pulls,
		openPulls,
		commitPulls,
		mergedPulls,
		repoPulls,
		repoMerged,
	};
}

function notFound(operation: string): GitHubError {
	return new GitHubError(
		operation,
		`${operation}に失敗しました: repo・Issue・ブランチのいずれかが見つからないか、agent の GitHub App がその repo にインストールされていません`,
		404,
		`${operation} → 404`,
	);
}

/** The planner's two questions used across the tests. */
export const twoQuestions: PlannerQuestion[] = [
	{
		id: "screen",
		question: "既存の通知設定画面はどうしますか？",
		options: [
			{ id: "replace", label: "置き換える", description: "古い画面を消す" },
			{ id: "keep", label: "並べて残す", description: "設定から隠す" },
		],
		recommended: "replace",
	},
	{
		id: "channel",
		question: "通知はどこに送りますか？",
		options: [
			{ id: "email", label: "メール", description: "" },
			{ id: "slack", label: "Slack", description: "既存の通知チャンネル" },
		],
		recommended: "slack",
	},
];

/** The thread ID the desks of these tests record their events under. */
export const THREAD_ID = "slack:C1:1.0";

/**
 * A desk over a fresh thread database with the fake users and GitHub, and a request asked {@link twoQuestions}.
 * `metrics.events` holds the request events the desk recorded (see `fakeMetrics`).
 *
 * @param locale The thread's language, which the store and the desk write their reasons in.
 */
export async function deskWithQuestions(locale: Locale = "ja") {
	const run = threadDatabase();
	let now = 1000;
	const store = new ThreadStore(
		run,
		() => now++,
		() => locale,
	);
	const fake = fakeGitHubOperations();
	const metrics = fakeMetrics();
	const desk = new QuestionDesk({
		store,
		users: fakeUsers(),
		github: fake.github,
		events: metrics.eventLog,
		threadId: THREAD_ID,
		locale: () => locale,
	});
	const requestId = insertRequest(run);
	const asked = await desk.ask(requestId, twoQuestions);
	return { run, store, desk, requestId, asked, metrics, ...fake };
}

/** A {@link GitHubError} as `GitHubClient` throws for a 403. */
export function forbidden(): GitHubError {
	return new GitHubError(
		"#42 へのコメント",
		"#42 へのコメントに失敗しました: agent の GitHub App にこの操作の権限がありません",
		403,
		"POST /repos/omni-stove/agent/issues/42/comments → 403",
	);
}
