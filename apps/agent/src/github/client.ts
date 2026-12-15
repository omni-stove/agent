import { stallOfComment } from "../github-events/bot-comments";
import type { LocaleSource } from "../i18n/locale";
import type {
	Env,
	GitHubOperations,
	IssueCloseReason,
	IssueRef,
	IssueState,
	LinkedIssue,
	MergedPullRequest,
	MergedPullRequestRef,
	OpenPullRequest,
	PullRequestRef,
	RepoFile,
	RepoName,
	RunArtifact,
	SubIssue,
	WorkflowRunConclusion,
	WorkflowRunState,
	WorkflowRunStatus,
} from "../types";
import { InstallationTokens, repoPath } from "./auth";
import {
	errorFromGraphQL,
	errorFromNetwork,
	errorFromResponse,
	GitHubError,
	type GraphQLError,
	gitHubError,
	type Operation,
} from "./errors";
import { type Fetch, GITHUB_API_URL, sendGitHubRequest } from "./http";
import type { GitHubWords } from "./messages";

/** What a {@link GitHubClient} is built from; see its constructor. */
export interface GitHubClientOptions {
	appId: string;
	privateKey: string;
	fetch?: Fetch;
	apiUrl?: string;
	now?: () => number;
	locale: LocaleSource;
}

/**
 * {@link GitHubOperations} over the GitHub REST API, as the agent App's installation on each repo.
 *
 * Get the shared instance with {@link gitHubClientFor}; construct one directly only in tests. Every method
 * throws {@link GitHubError} on failure; none retries. A 401 drops the cached token, so the next call
 * starts from a new one.
 */
export class GitHubClient implements GitHubOperations {
	// Assigned again by `withLocale`, so that the copy shares the installation tokens.
	#tokens: InstallationTokens;
	readonly #fetch: Fetch;
	readonly #apiUrl: string;
	readonly #options: GitHubClientOptions;
	readonly #locale: LocaleSource;
	#botLogin: Promise<string> | undefined;

	/**
	 * @param options `appId` / `privateKey` are `AGENT_GH_APP_ID` / `AGENT_GH_APP_PRIVATE_KEY`. `fetch`,
	 *   `apiUrl` and `now` (Unix epoch milliseconds) default to the global `fetch`, api.github.com and
	 *   `Date.now`. `locale` is the language of the `GitHubError` reasons it throws.
	 */
	constructor(options: GitHubClientOptions) {
		this.#options = options;
		this.#locale = options.locale;
		// Workers throws "Illegal invocation" when the global fetch is called detached from globalThis.
		this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
		this.#apiUrl = options.apiUrl ?? GITHUB_API_URL;
		this.#tokens = new InstallationTokens({
			appId: options.appId,
			privateKey: options.privateKey,
			fetch: this.#fetch,
			apiUrl: this.#apiUrl,
			now: options.now ?? Date.now,
		});
	}

	/**
	 * Returns a client that throws its reasons in `locale` (a thread's language), sharing this one's installation
	 * tokens so that they are still reused across the Worker's requests.
	 */
	withLocale(locale: LocaleSource): GitHubClient {
		const client = new GitHubClient({ ...this.#options, locale });
		client.#tokens = this.#tokens;
		return client;
	}

	async createIssue(input: {
		repo: RepoName;
		title: string;
		body: string;
		labels: readonly string[];
	}): Promise<IssueRef> {
		const response = await this.#send(input.repo, {
			operation: (words) => words.createIssue,
			method: "POST",
			path: `/repos/${repoPath(input.repo)}/issues`,
			body: { title: input.title, body: input.body, labels: input.labels },
		});
		const issue = (await response.json()) as {
			number: number;
			html_url: string;
		};
		return { repo: input.repo, number: issue.number, url: issue.html_url };
	}

	async commentOnIssue(input: {
		repo: RepoName;
		issue: number;
		body: string;
	}): Promise<{ url: string }> {
		const response = await this.#send(input.repo, {
			operation: (words) => words.commentOnIssue(input.issue),
			method: "POST",
			path: `/repos/${repoPath(input.repo)}/issues/${input.issue}/comments`,
			body: { body: input.body },
		});
		const comment = (await response.json()) as { html_url: string };
		return { url: comment.html_url };
	}

	async addLabels(input: {
		repo: RepoName;
		issue: number;
		labels: readonly string[];
	}): Promise<void> {
		if (input.labels.length === 0) {
			return;
		}
		await this.#send(input.repo, {
			operation: (words) => words.addLabels(input.issue, input.labels),
			method: "POST",
			path: `/repos/${repoPath(input.repo)}/issues/${input.issue}/labels`,
			body: { labels: input.labels },
		});
	}

	async addAssignees(input: {
		repo: RepoName;
		issue: number;
		assignees: readonly string[];
	}): Promise<void> {
		if (input.assignees.length === 0) {
			return;
		}
		await this.#send(input.repo, {
			operation: (words) => words.addAssignees(input.issue, input.assignees),
			method: "POST",
			path: `/repos/${repoPath(input.repo)}/issues/${input.issue}/assignees`,
			body: { assignees: input.assignees },
		});
	}

	async removeLabel(input: {
		repo: RepoName;
		issue: number;
		label: string;
	}): Promise<void> {
		const operation: Operation = (words) =>
			words.removeLabel(input.issue, input.label);
		const path = `/repos/${repoPath(input.repo)}/issues/${input.issue}/labels/${encodeURIComponent(input.label)}`;
		const response = await this.#send(input.repo, {
			operation,
			method: "DELETE",
			path,
			accept: [404],
		});
		if (response.status !== 404) {
			return;
		}
		// GitHub answers 404 both when the label is not on the issue and when the issue does not exist; only
		// the first is the "already removed" case this method lets through.
		const text = await response.clone().text();
		if (!/label does not exist/i.test(text)) {
			throw await errorFromResponse(
				operation,
				`DELETE ${path}`,
				response,
				this.#locale(),
			);
		}
	}

	async getWorkflowRun(input: {
		repo: RepoName;
		runId: string;
	}): Promise<WorkflowRunState> {
		const operation: Operation = (words) => words.readRun(input.runId);
		const path = `/repos/${repoPath(input.repo)}/actions/runs/${input.runId}`;
		this.#assertRunId(operation, path, input.runId);
		const response = await this.#send(input.repo, {
			operation,
			method: "GET",
			path,
		});
		const run = (await response.json()) as {
			status: WorkflowRunStatus | null;
			conclusion: WorkflowRunConclusion | null;
			run_attempt?: number;
			html_url: string;
		};
		// GitHub's schema lets `status` be null; such a run has not started, so it is read as waiting.
		const status = run.status ?? "queued";
		return {
			repo: input.repo,
			runId: input.runId,
			status,
			// GitHub may still report the conclusion of an earlier attempt while a re-run is in progress.
			conclusion: status === "completed" ? run.conclusion : null,
			// GitHub's schema marks run_attempt optional; a run that was never re-run is its first attempt.
			runAttempt: run.run_attempt ?? 1,
			url: run.html_url,
		};
	}

	/**
	 * Lists the artifacts named `name` that run `runId` uploaded, over all its attempts, as GitHub answers them
	 * (at most 100, which no run of the agent's workflows comes near).
	 *
	 * @throws {GitHubError} If `runId` is not numeric (nothing is sent), or GitHub fails.
	 */
	async listRunArtifacts(input: {
		repo: RepoName;
		runId: string;
		name: string;
	}): Promise<RunArtifact[]> {
		const operation: Operation = (words) =>
			words.listArtifacts(input.runId, input.name);
		const path = `/repos/${repoPath(input.repo)}/actions/runs/${input.runId}/artifacts?name=${encodeURIComponent(input.name)}&per_page=100`;
		this.#assertRunId(operation, path, input.runId);
		const response = await this.#send(input.repo, {
			operation,
			method: "GET",
			path,
		});
		const { artifacts } = (await response.json()) as {
			artifacts: {
				id: number;
				name: string;
				created_at: string | null;
				expired: boolean;
			}[];
		};
		return artifacts.map((artifact) => ({
			id: artifact.id,
			name: artifact.name,
			// GitHub's schema lets created_at be null; such an artifact is taken as the oldest.
			createdAt:
				artifact.created_at === null ? 0 : Date.parse(artifact.created_at),
			expired: artifact.expired,
		}));
	}

	/**
	 * Downloads artifact `artifactId` of `repo` as the ZIP archive GitHub serves (see `readZipEntry`).
	 *
	 * @throws {GitHubError} If GitHub or the storage it redirects to fails.
	 */
	async downloadArtifact(input: {
		repo: RepoName;
		artifactId: number;
	}): Promise<Uint8Array> {
		const operation: Operation = (words) =>
			words.downloadArtifact(input.artifactId);
		const path = `/repos/${repoPath(input.repo)}/actions/artifacts/${input.artifactId}/zip`;
		// GitHub answers with a redirect to a signed storage URL. Following it with fetch would send the
		// installation token to the storage host as well, which the storage rejects and must not see.
		const redirect = await this.#send(input.repo, {
			operation,
			method: "GET",
			path,
			accept: [302],
			redirect: "manual",
		});
		const location = redirect.headers.get("Location");
		if (redirect.status !== 302 || location === null) {
			throw this.#error({
				operation,
				why: (words) => words.noDownloadLocation,
				status: redirect.status,
				message: `GET ${path} → ${redirect.status} without Location`,
			});
		}
		let response: Response;
		try {
			response = await this.#fetch(location, { method: "GET" });
		} catch (cause) {
			throw errorFromNetwork(
				operation,
				`GET ${path} → Location`,
				cause,
				this.#locale(),
			);
		}
		if (!response.ok) {
			throw await errorFromResponse(
				operation,
				`GET ${path} → Location`,
				response,
				this.#locale(),
			);
		}
		return new Uint8Array(await response.arrayBuffer());
	}

	async getIssue(input: {
		repo: RepoName;
		issue: number;
	}): Promise<IssueState> {
		const response = await this.#send(input.repo, {
			operation: (words) => words.readIssue(input.issue),
			method: "GET",
			path: `/repos/${repoPath(input.repo)}/issues/${input.issue}`,
		});
		const issue = (await response.json()) as {
			number: number;
			title: string;
			html_url: string;
			state: "open" | "closed";
			state_reason?: string | null;
			labels: (string | { name?: string })[];
			body?: string | null;
		};
		return {
			repo: input.repo,
			number: issue.number,
			title: issue.title,
			state: issue.state,
			closeReason:
				issue.state === "closed" ? closeReasonOf(issue.state_reason) : null,
			labels: labelNames(issue.labels),
			// GitHub answers null for an issue whose body was left empty.
			body: issue.body ?? "",
			url: issue.html_url,
		};
	}

	async issueOrPullRequest(input: {
		repo: RepoName;
		number: number;
	}): Promise<"issue" | "pull_request"> {
		// The issues endpoint answers for pull requests too, marking them with `pull_request`; the pulls endpoint
		// would answer 404 for an issue, which could not be told from a number that does not exist.
		const response = await this.#send(input.repo, {
			operation: (words) => words.readIssue(input.number),
			method: "GET",
			path: `/repos/${repoPath(input.repo)}/issues/${input.number}`,
		});
		const issue = (await response.json()) as { pull_request?: unknown };
		return issue.pull_request === undefined || issue.pull_request === null
			? "issue"
			: "pull_request";
	}

	async updateIssueBody(input: {
		repo: RepoName;
		issue: number;
		body: string;
	}): Promise<void> {
		await this.#send(input.repo, {
			operation: (words) => words.updateIssueBody(input.issue),
			method: "PATCH",
			path: `/repos/${repoPath(input.repo)}/issues/${input.issue}`,
			body: { body: input.body },
		});
	}

	async listSubIssues(input: {
		repo: RepoName;
		issue: number;
	}): Promise<SubIssue[]> {
		const subIssues: SubIssue[] = [];
		for (let page = 1; ; page++) {
			const response = await this.#send(input.repo, {
				operation: (words) => words.listSubIssues(input.issue),
				method: "GET",
				path: `/repos/${repoPath(input.repo)}/issues/${input.issue}/sub_issues?per_page=${SUB_ISSUES_PAGE_SIZE}&page=${page}`,
			});
			const issues = (await response.json()) as {
				id: number;
				number: number;
				title: string;
				html_url: string;
				repository_url?: string;
				state: "open" | "closed";
				state_reason?: string | null;
				labels: (string | { name?: string })[];
			}[];
			for (const issue of issues) {
				subIssues.push({
					id: issue.id,
					repo: repoOf(issue.repository_url) ?? input.repo,
					number: issue.number,
					title: issue.title,
					state: issue.state,
					closeReason:
						issue.state === "closed" ? closeReasonOf(issue.state_reason) : null,
					labels: labelNames(issue.labels),
					url: issue.html_url,
				});
			}
			// The REST API pages by number; a short page is the last one.
			if (issues.length < SUB_ISSUES_PAGE_SIZE) {
				return subIssues;
			}
		}
	}

	async removeSubIssue(input: {
		repo: RepoName;
		issue: number;
		subIssue: Pick<SubIssue, "id" | "repo" | "number">;
	}): Promise<void> {
		const sub =
			input.subIssue.repo === input.repo
				? `#${input.subIssue.number}`
				: `${input.subIssue.repo}#${input.subIssue.number}`;
		await this.#send(input.repo, {
			operation: (words) => words.removeSubIssue(input.issue, sub),
			method: "DELETE",
			path: `/repos/${repoPath(input.repo)}/issues/${input.issue}/sub_issue`,
			body: { sub_issue_id: input.subIssue.id },
		});
	}

	async listBlockedBy(input: {
		repo: RepoName;
		issue: number;
	}): Promise<LinkedIssue[]> {
		const blockers: LinkedIssue[] = [];
		for (let page = 1; ; page++) {
			const response = await this.#send(input.repo, {
				operation: (words) => words.listBlockedBy(input.issue),
				method: "GET",
				path: `/repos/${repoPath(input.repo)}/issues/${input.issue}/dependencies/blocked_by?per_page=${BLOCKED_BY_PAGE_SIZE}&page=${page}`,
			});
			const issues = (await response.json()) as {
				number: number;
				html_url: string;
				repository_url?: string;
				state: "open" | "closed";
			}[];
			for (const issue of issues) {
				blockers.push({
					repo: repoOf(issue.repository_url) ?? input.repo,
					number: issue.number,
					state: issue.state,
					url: issue.html_url,
				});
			}
			if (issues.length < BLOCKED_BY_PAGE_SIZE) {
				return blockers;
			}
		}
	}

	async listOpenPullRequestsClosing(input: {
		repo: RepoName;
		issue: number;
	}): Promise<PullRequestRef[]> {
		const operation: Operation = (words) =>
			words.listOpenClosingPulls(input.issue);
		const [owner, name] = input.repo.split("/");
		const pulls: PullRequestRef[] = [];
		let after: string | null = null;
		do {
			const data: ClosingPullRequestsData =
				await this.#graphql<ClosingPullRequestsData>(input.repo, {
					operation,
					query: CLOSING_PULL_REQUESTS_QUERY,
					variables: {
						owner,
						name,
						number: input.issue,
						first: CLOSING_ISSUES_PAGE_SIZE,
						after,
					},
				});
			const references = data.repository?.issue?.closedByPullRequestsReferences;
			if (references === undefined || references === null) {
				throw this.#error({
					operation,
					why: (words) => words.issueMissing,
					status: 404,
					message: `POST /graphql → no issue ${input.repo}#${input.issue}`,
				});
			}
			for (const node of references.nodes ?? []) {
				// GitHub does not document whether `includeClosedPrs: false` also leaves merged PRs out.
				if (node !== null && node.state === "OPEN") {
					pulls.push({
						repo: node.repository.nameWithOwner as RepoName,
						number: node.number,
						url: node.url,
					});
				}
			}
			after = references.pageInfo.hasNextPage
				? references.pageInfo.endCursor
				: null;
		} while (after !== null);
		return pulls;
	}

	async listMergedPullRequestsClosing(input: {
		repo: RepoName;
		issue: number;
	}): Promise<MergedPullRequestRef[]> {
		const operation: Operation = (words) =>
			words.listMergedClosingPulls(input.issue);
		const [owner, name] = input.repo.split("/");
		const pulls: MergedPullRequestRef[] = [];
		let after: string | null = null;
		do {
			const data: ClosingPullRequestsData =
				await this.#graphql<ClosingPullRequestsData>(input.repo, {
					operation,
					query: MERGED_CLOSING_PULL_REQUESTS_QUERY,
					variables: {
						owner,
						name,
						number: input.issue,
						first: CLOSING_ISSUES_PAGE_SIZE,
						after,
					},
				});
			const references = data.repository?.issue?.closedByPullRequestsReferences;
			if (references === undefined || references === null) {
				throw this.#error({
					operation,
					why: (words) => words.issueMissing,
					status: 404,
					message: `POST /graphql → no issue ${input.repo}#${input.issue}`,
				});
			}
			for (const node of references.nodes ?? []) {
				const mergedAt = Date.parse(node?.mergedAt ?? "");
				if (node?.state === "MERGED" && !Number.isNaN(mergedAt)) {
					pulls.push({
						repo: node.repository.nameWithOwner as RepoName,
						number: node.number,
						url: node.url,
						mergedAt,
					});
				}
			}
			after = references.pageInfo.hasNextPage
				? references.pageInfo.endCursor
				: null;
		} while (after !== null);
		return pulls;
	}

	async closeIssue(input: {
		repo: RepoName;
		issue: number;
		reason?: IssueCloseReason;
	}): Promise<void> {
		await this.#send(input.repo, {
			operation: (words) => words.closeIssue(input.issue),
			method: "PATCH",
			path: `/repos/${repoPath(input.repo)}/issues/${input.issue}`,
			body: { state: "closed", state_reason: input.reason ?? "completed" },
		});
	}

	async listClosingIssues(input: {
		repo: RepoName;
		pull: number;
	}): Promise<IssueRef[]> {
		const operation: Operation = (words) => words.listClosingIssues(input.pull);
		const [owner, name] = input.repo.split("/");
		const issues: IssueRef[] = [];
		let after: string | null = null;
		do {
			const data: ClosingIssuesData = await this.#graphql<ClosingIssuesData>(
				input.repo,
				{
					operation,
					query: CLOSING_ISSUES_QUERY,
					variables: {
						owner,
						name,
						number: input.pull,
						first: CLOSING_ISSUES_PAGE_SIZE,
						after,
					},
				},
			);
			const references = data.repository?.pullRequest?.closingIssuesReferences;
			if (references === undefined || references === null) {
				throw this.#error({
					operation,
					why: (words) => words.pullMissing,
					status: 404,
					message: `POST /graphql → no pull request ${input.repo}#${input.pull}`,
				});
			}
			for (const node of references.nodes ?? []) {
				if (node !== null) {
					issues.push({
						repo: node.repository.nameWithOwner as RepoName,
						number: node.number,
						url: node.url,
					});
				}
			}
			after = references.pageInfo.hasNextPage
				? references.pageInfo.endCursor
				: null;
		} while (after !== null);
		return issues;
	}

	async pullRequestsOfCommit(
		repo: RepoName,
		sha: string,
	): Promise<PullRequestRef[]> {
		const operation: Operation = (words) =>
			words.listCommitPulls(sha.slice(0, 7));
		const base = `/repos/${repoPath(repo)}/commits/${sha}/pulls`;
		// The SHA comes from deployment events and goes into the path, where `..` or `/` would reach another
		// endpoint; escaping does not help, as fetch still resolves `..`.
		if (!/^[0-9a-f]{7,64}$/i.test(sha)) {
			throw this.#error({
				operation,
				why: (words) => words.shaNotHex,
				status: null,
				message: `GET ${base} → not sent: SHA is not hex`,
			});
		}
		const head = sha.toLowerCase();
		const pulls: PullRequestRef[] = [];
		for (let page = 1; ; page++) {
			const response = await this.#send(repo, {
				operation,
				method: "GET",
				path: `${base}?per_page=${COMMIT_PULLS_PAGE_SIZE}&page=${page}`,
			});
			const answered = (await response.json()) as {
				number: number;
				html_url: string;
				state: "open" | "closed";
				head: { sha: string };
				base?: { repo?: { full_name?: string } | null };
			}[];
			// GitHub also lists the pull requests that merely contain the commit, such as merged ones whose
			// history it is part of.
			for (const pull of answered) {
				if (
					pull.state === "open" &&
					pull.head.sha.toLowerCase().startsWith(head)
				) {
					pulls.push({
						repo: (pull.base?.repo?.full_name as RepoName | undefined) ?? repo,
						number: pull.number,
						url: pull.html_url,
					});
				}
			}
			if (answered.length < COMMIT_PULLS_PAGE_SIZE) {
				return pulls;
			}
		}
	}

	async requestFix(input: {
		repo: RepoName;
		pull: number;
		request: string;
	}): Promise<void> {
		const repo = repoPath(input.repo);
		const operation: Operation = (words) => words.requestFix(input.pull);
		const read = await this.#send(input.repo, {
			operation: (words) => words.readPull(input.pull),
			method: "GET",
			path: `/repos/${repo}/pulls/${input.pull}`,
		});
		const pull = (await read.json()) as {
			state: "open" | "closed";
			head: { repo: { full_name: string } | null };
			base: { repo: { default_branch: string } };
		};
		if (pull.state !== "open") {
			throw this.#error({
				operation,
				stopped: true,
				why: (words) => words.pullClosed,
				status: 409,
				message: `GET /repos/${repo}/pulls/${input.pull} → ${pull.state}`,
			});
		}
		// The App can only push to branches of the repos it is installed on; a fork's branch belongs to its author.
		if (pull.head.repo?.full_name.toLowerCase() !== input.repo.toLowerCase()) {
			throw this.#error({
				operation,
				stopped: true,
				why: (words) => words.pullHeadElsewhere,
				status: 409,
				message: `GET /repos/${repo}/pulls/${input.pull} → head in ${pull.head.repo?.full_name ?? "a deleted repo"}`,
			});
		}
		const path = `/repos/${repo}/actions/workflows/${FIX_REQUEST_WORKFLOW}/dispatches`;
		const response = await this.#send(input.repo, {
			operation,
			method: "POST",
			path,
			body: {
				ref: pull.base.repo.default_branch,
				inputs: { "pr-number": String(input.pull), request: input.request },
			},
			accept: [404],
		});
		if (response.status === 404) {
			throw this.#error({
				operation,
				why: (words) => words.noFixWorkflow(input.repo, FIX_REQUEST_WORKFLOW),
				status: 404,
				message: `POST ${path} → 404`,
			});
		}
	}

	async listOpenPullRequests(input: {
		repo: RepoName;
		limit: number;
	}): Promise<{ pulls: OpenPullRequest[]; totalCount: number }> {
		const operation: Operation = (words) => words.listOpenPulls(input.repo);
		const [owner, name] = input.repo.split("/");
		const [data, fixing] = await Promise.all([
			this.#graphql<OpenPullRequestsData>(input.repo, {
				operation,
				query: OPEN_PULL_REQUESTS_QUERY,
				variables: {
					owner,
					name,
					first: Math.min(Math.max(input.limit, 1), OPEN_PULLS_MAX),
				},
			}),
			this.#pullsBeingFixed(input.repo),
		]);
		const connection = data.repository?.pullRequests;
		if (connection === undefined || connection === null) {
			throw this.#error({
				operation,
				why: (words) => words.repoMissing,
				status: 404,
				message: `POST /graphql → no repository ${input.repo}`,
			});
		}
		return {
			pulls: (connection.nodes ?? [])
				.filter((node) => node !== null)
				.map((node) => openPullRequestOf(input.repo, node, fixing)),
			totalCount: connection.totalCount,
		};
	}

	async getOpenPullRequest(input: {
		repo: RepoName;
		pull: number;
	}): Promise<OpenPullRequest | null> {
		const operation: Operation = (words) => words.readPull(input.pull);
		const [owner, name] = input.repo.split("/");
		const [data, fixing] = await Promise.all([
			this.#graphql<OpenPullRequestData>(input.repo, {
				operation,
				query: OPEN_PULL_REQUEST_QUERY,
				variables: { owner, name, number: input.pull },
			}),
			this.#pullsBeingFixed(input.repo),
		]);
		const node = data.repository?.pullRequest;
		if (node === undefined || node === null) {
			throw this.#error({
				operation,
				why: (words) => words.pullMissing,
				status: 404,
				message: `POST /graphql → no pull request ${input.repo}#${input.pull}`,
			});
		}
		return node.state === "OPEN"
			? openPullRequestOf(input.repo, node, fixing)
			: null;
	}

	async listMergedPullRequests(input: {
		repo: RepoName;
		since: number;
		until: number;
		limit: number;
	}): Promise<{ pulls: MergedPullRequest[]; totalCount: number }> {
		const data = await this.#graphql<MergedPullRequestsData>(input.repo, {
			operation: (words) => words.listMergedPulls(input.repo),
			query: MERGED_PULL_REQUESTS_QUERY,
			variables: {
				query: `repo:${input.repo} is:pr is:merged merged:${searchTime(input.since)}..${searchTime(input.until)}`,
				first: Math.min(Math.max(input.limit, 1), SEARCH_MAX),
			},
		});
		const found = data.search.nodes ?? [];
		const pulls = found
			.filter(
				(node): node is MergedPullRequestNode =>
					node !== null && node.mergedAt !== undefined,
			)
			.map((node) => ({
				repo: input.repo,
				number: node.number,
				title: node.title,
				url: node.url,
				author: node.author?.login ?? null,
				mergedAt: Date.parse(node.mergedAt),
			}));
		// The search's range includes `until`, which the next window starts at; one merged there is left to it.
		const inWindow = pulls.filter(
			(pull) => pull.mergedAt >= input.since && pull.mergedAt < input.until,
		);
		return {
			pulls: inWindow.sort((a, b) => a.mergedAt - b.mergedAt),
			totalCount: data.search.issueCount - (pulls.length - inWindow.length),
		};
	}

	async readFile(input: {
		repo: RepoName;
		path: string;
		ref?: string;
	}): Promise<RepoFile | null> {
		const repo = repoPath(input.repo);
		const operation: Operation = (words) => words.readFile(input.path);
		const query =
			input.ref === undefined ? "" : `?ref=${encodeURIComponent(input.ref)}`;
		const path = `/repos/${repo}/contents/${this.#filePath(operation, "GET", input.repo, input.path)}${query}`;
		const response = await this.#send(input.repo, {
			operation,
			method: "GET",
			path,
			// GitHub also answers 404 for an empty repo, which has no file at any path either.
			accept: [404],
		});
		if (response.status === 404) {
			return null;
		}
		const answer = (await response.json()) as
			| { type?: string; encoding?: string; content?: string; sha?: string }
			| unknown[];
		if (
			Array.isArray(answer) ||
			answer.type !== "file" ||
			typeof answer.sha !== "string"
		) {
			throw this.#error({
				operation,
				why: (words) => words.notAFile,
				status: response.status,
				message: `GET ${path} → not a file`,
			});
		}
		let content = answer.content;
		// The contents endpoint leaves out the content of a file over 1 MB (encoding `none`); the blobs endpoint
		// serves up to 100 MB.
		if (answer.encoding !== "base64") {
			const blob = await this.#send(input.repo, {
				operation,
				method: "GET",
				path: `/repos/${repo}/git/blobs/${answer.sha}`,
			});
			const read = (await blob.json()) as {
				encoding?: string;
				content?: string;
			};
			if (read.encoding !== "base64") {
				throw this.#error({
					operation,
					why: (words) => words.unexpectedAnswer,
					status: blob.status,
					message: `GET /repos/${repo}/git/blobs/${answer.sha} → encoding ${read.encoding}`,
				});
			}
			content = read.content;
		}
		return {
			path: input.path,
			content: utf8FromBase64(content ?? ""),
			sha: answer.sha,
		};
	}

	async createBranch(input: {
		repo: RepoName;
		branch: string;
	}): Promise<{ base: string; sha: string }> {
		const repo = repoPath(input.repo);
		const operation: Operation = (words) => words.createBranch(input.branch);
		const base = await this.#defaultBranch(input.repo);
		const head = await this.#send(input.repo, {
			operation,
			method: "GET",
			path: `/repos/${repo}/git/ref/heads/${base.split("/").map(encodeURIComponent).join("/")}`,
		});
		const ref = (await head.json()) as { object?: { sha?: string } };
		const sha = ref.object?.sha;
		if (typeof sha !== "string") {
			throw this.#error({
				operation,
				why: (words) => words.unexpectedAnswer,
				status: head.status,
				message: `GET /repos/${repo}/git/ref/heads/${base} → no object SHA`,
			});
		}
		await this.#send(input.repo, {
			operation,
			method: "POST",
			path: `/repos/${repo}/git/refs`,
			body: { ref: `refs/heads/${input.branch}`, sha },
		});
		return { base, sha };
	}

	async commitFile(input: {
		repo: RepoName;
		branch: string;
		path: string;
		content: string;
		message: string;
		sha: string | null;
	}): Promise<{ commitSha: string; blobSha: string }> {
		const operation: Operation = (words) =>
			words.commitFile(input.path, input.branch);
		const path = `/repos/${repoPath(input.repo)}/contents/${this.#filePath(operation, "PUT", input.repo, input.path)}`;
		const response = await this.#send(input.repo, {
			operation,
			method: "PUT",
			path,
			body: {
				message: input.message,
				content: base64FromUtf8(input.content),
				branch: input.branch,
				...(input.sha === null ? {} : { sha: input.sha }),
			},
		});
		const answer = (await response.json()) as {
			content?: { sha?: string } | null;
			commit?: { sha?: string };
		};
		const commitSha = answer.commit?.sha;
		const blobSha = answer.content?.sha;
		if (typeof commitSha !== "string" || typeof blobSha !== "string") {
			throw this.#error({
				operation,
				why: (words) => words.unexpectedAnswer,
				status: response.status,
				message: `PUT ${path} → no commit or content SHA`,
			});
		}
		return { commitSha, blobSha };
	}

	async createPullRequest(input: {
		repo: RepoName;
		head: string;
		title: string;
		body: string;
	}): Promise<PullRequestRef> {
		const base = await this.#defaultBranch(input.repo);
		const response = await this.#send(input.repo, {
			operation: (words) => words.createPull(input.head),
			method: "POST",
			path: `/repos/${repoPath(input.repo)}/pulls`,
			body: {
				title: input.title,
				body: input.body,
				head: input.head,
				base,
			},
		});
		const pull = (await response.json()) as {
			number: number;
			html_url: string;
		};
		return { repo: input.repo, number: pull.number, url: pull.html_url };
	}

	async dispatchWorkflow(input: {
		repo: RepoName;
		workflow: string;
		inputs: Record<string, string>;
	}): Promise<"dispatched" | "no_workflow"> {
		const operation: Operation = (words) =>
			words.dispatchWorkflow(input.workflow);
		const path = `/repos/${repoPath(input.repo)}/actions/workflows/${input.workflow}/dispatches`;
		// The name goes into the path, where `/` or `..` would reach another endpoint.
		if (!WORKFLOW_FILE.test(input.workflow)) {
			throw this.#error({
				operation,
				why: (words) => words.workflowNameInvalid,
				status: null,
				message: `POST ${path} → not sent: not a workflow file name`,
			});
		}
		const ref = await this.#defaultBranch(input.repo);
		const response = await this.#send(input.repo, {
			operation,
			method: "POST",
			path,
			body: { ref, inputs: input.inputs },
			accept: [404],
		});
		return response.status === 404 ? "no_workflow" : "dispatched";
	}

	/** Returns the name of `repo`'s default branch, read from GitHub each time. */
	async #defaultBranch(repo: RepoName): Promise<string> {
		const operation: Operation = (words) => words.readRepo(repo);
		const response = await this.#send(repo, {
			operation,
			method: "GET",
			path: `/repos/${repoPath(repo)}`,
		});
		const answer = (await response.json()) as { default_branch?: string };
		if (
			typeof answer.default_branch !== "string" ||
			answer.default_branch === ""
		) {
			throw this.#error({
				operation,
				why: (words) => words.unexpectedAnswer,
				status: response.status,
				message: `GET /repos/${repoPath(repo)} → no default_branch`,
			});
		}
		return answer.default_branch;
	}

	/**
	 * Returns `path` (a file's path in a repo) escaped segment by segment for the contents endpoint.
	 *
	 * @throws {GitHubError} Saying the `method` request was not sent, if `path` has an empty, `.` or `..` segment:
	 *   fetch resolves `..` even when escaped, which would reach another endpoint.
	 */
	#filePath(
		operation: Operation,
		method: string,
		repo: RepoName,
		path: string,
	): string {
		const segments = path.split("/");
		if (
			segments.some(
				(segment) => segment === "" || segment === "." || segment === "..",
			)
		) {
			throw this.#error({
				operation,
				why: (words) => words.unsafePath,
				status: null,
				message: `${method} /repos/${repoPath(repo)}/contents/${path} → not sent: unsafe path`,
			});
		}
		return segments.map(encodeURIComponent).join("/");
	}

	/**
	 * Returns the numbers of the pull requests of `repo` that a queued or running `fix-request.yml` run is fixing,
	 * read from the runs' names (`fix-request #<number>`, the caller workflow's `run-name`). A repo without the
	 * workflow gives an empty set.
	 */
	async #pullsBeingFixed(repo: RepoName): Promise<Set<number>> {
		const path = `/repos/${repoPath(repo)}/actions/workflows/${FIX_REQUEST_WORKFLOW}/runs?per_page=${FIX_REQUEST_RUNS_PAGE_SIZE}`;
		const response = await this.#send(repo, {
			operation: (words) => words.listFixRuns(repo),
			method: "GET",
			path,
			accept: [404],
		});
		if (response.status === 404) {
			return new Set();
		}
		const { workflow_runs: runs } = (await response.json()) as {
			workflow_runs: { status: string; display_title: string }[];
		};
		const fixing = new Set<number>();
		for (const run of runs) {
			const match = FIX_REQUEST_RUN_NAME.exec(run.display_title);
			if (run.status !== "completed" && match !== null) {
				fixing.add(Number(match[1]));
			}
		}
		return fixing;
	}

	/**
	 * Returns the login GitHub shows for what the App does as an installation (`<slug>[bot]`, the `sender` of a
	 * webhook event the App caused), read from `GET /app` once and then kept for the client's lifetime.
	 *
	 * Not part of {@link GitHubOperations}: only the GitHub webhook needs it, to tell the labels the App set.
	 *
	 * @throws {GitHubError} If GitHub refuses the App's JWT or answers without a slug. A failure is not kept, so
	 *   the next call asks again.
	 */
	appBotLogin(): Promise<string> {
		if (this.#botLogin === undefined) {
			const lookup = this.#readBotLogin();
			this.#botLogin = lookup;
			lookup.catch(() => {
				if (this.#botLogin === lookup) {
					this.#botLogin = undefined;
				}
			});
		}
		return this.#botLogin;
	}

	async #readBotLogin(): Promise<string> {
		const operation: Operation = (words) => words.readApp;
		const locale = this.#locale();
		const response = await sendGitHubRequest(this.#fetch, {
			apiUrl: this.#apiUrl,
			operation,
			locale,
			method: "GET",
			path: "/app",
			authorization: `Bearer ${await this.#tokens.appJwt(locale)}`,
		});
		const app = (await response.json()) as { slug?: unknown };
		if (typeof app.slug !== "string" || app.slug === "") {
			throw this.#error({
				operation,
				why: (words) => words.noAppSlug,
				status: response.status,
				message: "GET /app returned no slug",
			});
		}
		return `${app.slug}[bot]`;
	}

	/**
	 * Builds the {@link GitHubError} of a failure the client itself finds in GitHub's answer, in the client's
	 * language: 「<operation>に失敗しました: <why>」, or 「<operation>をやめました: <why>」 when `stopped` (it
	 * was refused before the request that does it was sent).
	 */
	#error(input: {
		operation: Operation;
		why: (words: GitHubWords) => string;
		status: number | null;
		message: string;
		stopped?: boolean;
	}): GitHubError {
		return gitHubError(
			{
				operation: input.operation,
				reason: (words, operation) =>
					input.stopped === true
						? words.stopped(operation, input.why(words))
						: words.failed(operation, input.why(words)),
				status: input.status,
				message: input.message,
			},
			this.#locale(),
		);
	}

	/**
	 * Throws unless `runId` is a GitHub Actions run ID. The ID comes from webhooks and workflow results and goes
	 * into the path, where `..` or `/` would reach another endpoint; escaping does not help, as fetch still
	 * resolves `..`.
	 *
	 * @throws {GitHubError} Saying the request for `operation` on `path` was not sent.
	 */
	#assertRunId(operation: Operation, path: string, runId: string): void {
		if (!/^[1-9][0-9]*$/.test(runId)) {
			throw this.#error({
				operation,
				why: (words) => words.runIdNotNumeric,
				status: null,
				message: `GET ${path} → not sent: run ID is not numeric`,
			});
		}
	}

	/**
	 * Sends one GraphQL query and returns its `data`.
	 *
	 * @throws {GitHubError} If the request fails, or GitHub answers with `errors` (it does so with status 200).
	 *   Partial `data` alongside `errors` is not returned, so that a caller never acts on an incomplete answer.
	 */
	async #graphql<T>(
		repo: RepoName,
		request: {
			operation: Operation;
			query: string;
			variables: Record<string, unknown>;
		},
	): Promise<T> {
		const response = await this.#send(repo, {
			operation: request.operation,
			method: "POST",
			path: "/graphql",
			body: { query: request.query, variables: request.variables },
		});
		const body = (await response.json()) as {
			data?: T | null;
			errors?: GraphQLError[];
		};
		if (body.errors !== undefined && body.errors.length > 0) {
			throw errorFromGraphQL(
				request.operation,
				"POST /graphql",
				response,
				body.errors,
				this.#locale(),
			);
		}
		if (body.data === undefined || body.data === null) {
			throw this.#error({
				operation: request.operation,
				why: (words) => words.noData,
				status: response.status,
				message: `POST /graphql → ${response.status}: no data`,
			});
		}
		return body.data;
	}

	async #send(
		repo: RepoName,
		request: {
			operation: Operation;
			method: string;
			path: string;
			body?: unknown;
			accept?: readonly number[];
			redirect?: "follow" | "manual";
		},
	): Promise<Response> {
		const locale = this.#locale();
		const token = await this.#tokens.tokenFor(repo, locale);
		try {
			return await sendGitHubRequest(this.#fetch, {
				...request,
				locale,
				apiUrl: this.#apiUrl,
				authorization: `token ${token}`,
			});
		} catch (error) {
			if (error instanceof GitHubError && error.status === 401) {
				await this.#tokens.invalidate(repo, token);
			}
			throw error;
		}
	}
}

const clients = new Map<string, GitHubClient>();

/**
 * Returns the {@link GitHubClient} for the Worker's App credentials, shared across requests in the isolate so
 * that installation tokens are reused until they expire.
 *
 * @param locale The language of the reasons it throws: a thread's (`ThreadSession`), or a channel's.
 */
export function gitHubClientFor(env: Env, locale: LocaleSource): GitHubClient {
	const key = `${env.AGENT_GH_APP_ID}\n${env.AGENT_GH_APP_PRIVATE_KEY}`;
	let client = clients.get(key);
	if (client === undefined) {
		client = new GitHubClient({
			appId: env.AGENT_GH_APP_ID,
			privateKey: env.AGENT_GH_APP_PRIVATE_KEY,
			locale,
		});
		clients.set(key, client);
	}
	return client.withLocale(locale);
}

function closeReasonOf(
	reason: string | null | undefined,
): IssueCloseReason | null {
	return reason === "completed" ||
		reason === "not_planned" ||
		reason === "duplicate"
		? reason
		: null;
}

function labelNames(labels: readonly (string | { name?: string })[]): string[] {
	return labels
		.map((label) => (typeof label === "string" ? label : label.name))
		.filter((name): name is string => typeof name === "string");
}

// An issue names its repo only through `repository_url` (`<api>/repos/owner/name`).
function repoOf(repositoryUrl: string | undefined): RepoName | null {
	const match = /\/repos\/([^/]+)\/([^/]+)$/.exec(repositoryUrl ?? "");
	return match === null ? null : `${match[1]}/${match[2]}`;
}

// The REST API's largest page.
const SUB_ISSUES_PAGE_SIZE = 100;
const BLOCKED_BY_PAGE_SIZE = 100;
const COMMIT_PULLS_PAGE_SIZE = 100;

// The REST API has no endpoint for a pull request's closing issues; only GraphQL exposes them.
const CLOSING_ISSUES_QUERY = `query ($owner: String!, $name: String!, $number: Int!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      closingIssuesReferences(first: $first, after: $after) {
        nodes { number url repository { nameWithOwner } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

// GraphQL's largest page.
const CLOSING_ISSUES_PAGE_SIZE = 100;

interface ClosingIssuesData {
	repository: {
		pullRequest: {
			closingIssuesReferences: {
				nodes:
					| ({
							number: number;
							url: string;
							repository: { nameWithOwner: string };
					  } | null)[]
					| null;
				pageInfo: { hasNextPage: boolean; endCursor: string | null };
			} | null;
		} | null;
	} | null;
}

// The REST API has no endpoint for the pull requests that close an issue; only GraphQL exposes them.
const CLOSING_PULL_REQUESTS_QUERY = `query ($owner: String!, $name: String!, $number: Int!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      closedByPullRequestsReferences(first: $first, after: $after, includeClosedPrs: false) {
        nodes { number url state repository { nameWithOwner } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

// `includeClosedPrs: true`, since a merged pull request is no longer open.
const MERGED_CLOSING_PULL_REQUESTS_QUERY = `query ($owner: String!, $name: String!, $number: Int!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      closedByPullRequestsReferences(first: $first, after: $after, includeClosedPrs: true) {
        nodes { number url state mergedAt repository { nameWithOwner } }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

interface ClosingPullRequestsData {
	repository: {
		issue: {
			closedByPullRequestsReferences: {
				nodes:
					| ({
							number: number;
							url: string;
							state: "OPEN" | "CLOSED" | "MERGED";
							/** Asked only by the merged pull requests' query. */
							mergedAt?: string | null;
							repository: { nameWithOwner: string };
					  } | null)[]
					| null;
				pageInfo: { hasNextPage: boolean; endCursor: string | null };
			} | null;
		} | null;
	} | null;
}

// GitHub caps a connection's page at 100. More open PRs than this is past what a chat card can show anyway.
const OPEN_PULLS_MAX = 50;

// GitHub caps a search's page at 100.
const SEARCH_MAX = 100;

const MERGED_PULL_REQUESTS_QUERY = `query ($query: String!, $first: Int!) {
  search(type: ISSUE, query: $query, first: $first) {
    issueCount
    nodes { ... on PullRequest { number title url mergedAt author { login } } }
  }
}`;

interface MergedPullRequestNode {
	number: number;
	title: string;
	url: string;
	mergedAt: string;
	author: { login: string } | null;
}

interface MergedPullRequestsData {
	search: {
		issueCount: number;
		// A node that is not a pull request comes back empty; the query asks only for pull requests, though.
		nodes: (Partial<MergedPullRequestNode> | null)[] | null;
	};
}

// Search takes ISO 8601 without milliseconds.
function searchTime(at: number): string {
	return new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** A file name directly in `.github/workflows`, the only place GitHub reads workflows from. */
const WORKFLOW_FILE = /^[A-Za-z0-9_.-]+\.ya?ml$/;

// atob and btoa work on strings of bytes, not on text.
function utf8FromBase64(base64: string): string {
	// GitHub wraps the contents endpoint's base64 at 60 characters.
	const bytes = atob(base64.replace(/\s/g, ""));
	return new TextDecoder().decode(
		Uint8Array.from(bytes, (byte) => byte.charCodeAt(0)),
	);
}

function base64FromUtf8(text: string): string {
	const bytes = new TextEncoder().encode(text);
	let binary = "";
	// String.fromCharCode takes its bytes as arguments, which overflow the stack for a large file in one call.
	for (let start = 0; start < bytes.length; start += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
	}
	return btoa(binary);
}

// The fix is not handed to issue-worker, which rebuilds from the base and merges the PR's branch in, bringing the
// conflicts with the base along. Nor is it started by pushing an empty commit: GitHub starts no `pull_request`
// workflow on a conflicting PR, so neither CI Gate's autofix nor the resolution would begin.
/** The workflow omni-stove/.github's install.sh writes to fix a pull request on request (`workflow_dispatch`). */
const FIX_REQUEST_WORKFLOW = "fix-request.yml";

// The head commit does not tell whether a fix is under way, so the runs are told apart by name.
/** The name of a `fix-request.yml` run, from its caller's `run-name`: `fix-request #<PR number>`. */
const FIX_REQUEST_RUN_NAME = /^fix-request #(\d+)$/;

/**
 * How many of the latest `fix-request.yml` runs are read to find the running ones. A run is queued or running for
 * minutes, so the running ones are among the latest unless many more were dispatched since.
 */
const FIX_REQUEST_RUNS_PAGE_SIZE = 30;

// CI Gate upserts one comment per PR, but people may comment after it; the last 30 are enough to still find it.
const PULL_REQUEST_FIELDS = `number title url state isDraft isCrossRepository mergeable reviewDecision updatedAt headRefOid
  author { login }
  assignees(first: 10) { nodes { login } }
  reviewRequests(first: 10) { nodes { requestedReviewer { __typename ... on User { login } } } }
  latestReviews(first: 10) { nodes { author { __typename login } } }
  commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } } } }
  comments(last: 30) { nodes { body updatedAt author { __typename } } }`;

const OPEN_PULL_REQUESTS_QUERY = `query ($owner: String!, $name: String!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: $first, orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      nodes { ${PULL_REQUEST_FIELDS} }
    }
  }
}`;

const OPEN_PULL_REQUEST_QUERY = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { ${PULL_REQUEST_FIELDS} }
  }
}`;

interface PullRequestNode {
	number: number;
	title: string;
	url: string;
	state: "OPEN" | "CLOSED" | "MERGED";
	isDraft: boolean;
	isCrossRepository: boolean;
	mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
	reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
	updatedAt: string;
	headRefOid: string;
	author: { login: string } | null;
	assignees: { nodes: ({ login: string } | null)[] | null };
	reviewRequests: {
		nodes:
			| ({
					requestedReviewer:
						| { __typename: "User"; login: string }
						| { __typename: "Team" | "Bot" | "Mannequin" }
						| null;
			  } | null)[]
			| null;
	};
	latestReviews: {
		nodes:
			| ({ author: { __typename: string; login: string } | null } | null)[]
			| null;
	} | null;
	commits: {
		nodes:
			| ({
					commit: {
						committedDate: string;
						statusCheckRollup: {
							state: "SUCCESS" | "FAILURE" | "ERROR" | "PENDING" | "EXPECTED";
						} | null;
					};
			  } | null)[]
			| null;
	};
	comments: {
		nodes:
			| ({
					body: string;
					updatedAt: string;
					author: { __typename: string } | null;
			  } | null)[]
			| null;
	};
}

interface OpenPullRequestsData {
	repository: {
		pullRequests: {
			totalCount: number;
			nodes: (PullRequestNode | null)[] | null;
		} | null;
	} | null;
}

interface OpenPullRequestData {
	repository: { pullRequest: PullRequestNode | null } | null;
}

// GitHub logins are case-insensitive.
function uniqueLogins(logins: readonly string[]): string[] {
	const unique: string[] = [];
	for (const login of logins) {
		if (!unique.some((seen) => seen.toLowerCase() === login.toLowerCase())) {
			unique.push(login);
		}
	}
	return unique;
}

function openPullRequestOf(
	repo: RepoName,
	node: PullRequestNode,
	fixing: ReadonlySet<number>,
): OpenPullRequest {
	const head = node.commits.nodes?.at(-1)?.commit ?? null;
	let stalled: OpenPullRequest["stalled"] = null;
	for (const comment of node.comments.nodes ?? []) {
		// Only CI Gate's own comment counts; a person quoting it starts with the marker too.
		if (comment === null || comment.author?.__typename !== "Bot") {
			continue;
		}
		const stall = stallOfComment(comment.body.replace(/\r\n/g, "\n"));
		const at = Date.parse(comment.updatedAt);
		if (stall !== null && (stalled === null || at >= stalled.at)) {
			stalled = { stall, at };
		}
	}
	const rollup = head?.statusCheckRollup?.state ?? null;
	return {
		repo,
		number: node.number,
		title: node.title,
		url: node.url,
		author: node.author?.login ?? null,
		assignees: (node.assignees.nodes ?? []).flatMap((assignee) =>
			assignee === null ? [] : [assignee.login],
		),
		reviewers: uniqueLogins([
			...(node.reviewRequests?.nodes ?? []).flatMap((request) =>
				request?.requestedReviewer?.__typename === "User"
					? [request.requestedReviewer.login]
					: [],
			),
			// A reviewer leaves `reviewRequests` once they review, yet is still who the PR waits on.
			...(node.latestReviews?.nodes ?? []).flatMap((review) =>
				review?.author?.__typename === "User" ? [review.author.login] : [],
			),
		]),
		draft: node.isDraft,
		crossRepository: node.isCrossRepository,
		mergeable:
			node.mergeable === "MERGEABLE"
				? "mergeable"
				: node.mergeable === "CONFLICTING"
					? "conflicting"
					: "unknown",
		reviewDecision:
			node.reviewDecision === null
				? null
				: node.reviewDecision === "APPROVED"
					? "approved"
					: node.reviewDecision === "CHANGES_REQUESTED"
						? "changes_requested"
						: "review_required",
		checks:
			rollup === null
				? null
				: rollup === "SUCCESS"
					? "success"
					: rollup === "FAILURE" || rollup === "ERROR"
						? "failure"
						: "pending",
		headSha: node.headRefOid,
		headCommittedAt: head === null ? 0 : Date.parse(head.committedDate),
		stalled,
		fixRequested: fixing.has(node.number),
		updatedAt: Date.parse(node.updatedAt),
	};
}
