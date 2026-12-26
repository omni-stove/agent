import type Anthropic from "@anthropic-ai/sdk";
import type { DiscordGateway } from "./agents/discord-gateway";
import type { BookingPost } from "./bookings/card";
import type { CalendarChangePost } from "./calendar-changes/card";
import type { Locale } from "./i18n/locale";
import type { TimeZone } from "./i18n/time-zone";
import type { ImageRequestRecord } from "./images/store";
import type { ImageUse } from "./images/uses";
import type { MeetingPrepPost } from "./meeting-prep/card";
import type { MeetingPost } from "./meetings/card";
import type { PlannerResult } from "./planner/types";
import type { PreviewLoginDraft } from "./preview/logins";
import type {
	CiGateResult,
	IssueWorkerResult,
	PostJsonEnvelope,
} from "./results/types";

/**
 * The Worker's environment: the bindings from wrangler.jsonc (generated into `CloudflareBindings` by
 * `make cf-typegen`) plus the secrets, which wrangler cannot see. Locally the secrets come from
 * apps/agent/.env (see .env.example); in production from `wrangler secret put`.
 */
export interface Env extends CloudflareBindings {
	/**
	 * The `DiscordGateway` Durable Object, which holds the connection to Discord's Gateway; reach it with
	 * `discordGatewayFor` (src/agents/discord-gateway-handle.ts), which leaves it alone while Discord is off.
	 */
	DISCORD_GATEWAY: DurableObjectNamespace<DiscordGateway>;
	/**
	 * Bot token (`xoxb-…`) of the Slack app. Slack is on when both Slack secrets are set (see
	 * src/chat/platforms/slack.ts); the agent needs at least one platform on.
	 */
	SLACK_BOT_TOKEN?: string;
	/** Signing secret of the Slack app, used to verify Events API and Interactivity requests. */
	SLACK_SIGNING_SECRET?: string;
	/**
	 * Microsoft App ID of the Teams bot (Azure Bot registration). Teams is on when it, `TEAMS_APP_PASSWORD` and
	 * `TEAMS_APP_TENANT_ID` are set (see src/chat/platforms/teams.ts).
	 */
	TEAMS_APP_ID?: string;
	/** Client secret of the app in `TEAMS_APP_ID`. */
	TEAMS_APP_PASSWORD?: string;
	/** Tenant ID of the app in `TEAMS_APP_ID`, a SingleTenant one; activities from other tenants are refused. */
	TEAMS_APP_TENANT_ID?: string;
	/**
	 * The Bot Framework service URL the bot posts to at the top level of a channel, where no incoming activity names
	 * one; unset means `DEFAULT_TEAMS_SERVICE_URL`.
	 */
	TEAMS_SERVICE_URL?: string;
	/** Bot token of the Discord application. Discord is on when the three Discord secrets are set (see src/chat/platforms/discord.ts). */
	DISCORD_BOT_TOKEN?: string;
	/** Public key of the Discord application, used to verify interaction requests (Ed25519). */
	DISCORD_PUBLIC_KEY?: string;
	/** ID of the Discord application. */
	DISCORD_APPLICATION_ID?: string;
	/**
	 * ID of the Discord server (guild) the agent talks in. Not one of Discord's secrets: without it the agent still
	 * answers in threads, but cannot post at the top level of a channel (the daily pull request digests).
	 */
	DISCORD_GUILD_ID?: string;
	/**
	 * Teams user IDs of the root admins of the agent (see `rootAdminCheckFor`), separated by commas. Unset means
	 * no one on Teams is.
	 */
	TEAMS_ADMINS?: string;
	ANTHROPIC_API_KEY: string;
	/** ID of the `omni-stove-agent` GitHub App. Labels only start the planner and issue-worker if this App sets them. */
	AGENT_GH_APP_ID: string;
	/** PEM private key of the `omni-stove-agent` GitHub App. */
	AGENT_GH_APP_PRIVATE_KEY: string;
	/** Bearer token the planner sends to `GET /api/planner/references` and the download URLs it returns. */
	AGENT_API_TOKEN: string;
	/**
	 * HMAC-SHA256 key of the planner webhook's `X-Planner-Signature`. The result webhook does not use it: it
	 * verifies the senders' GitHub Actions OIDC tokens.
	 */
	AGENT_WEBHOOK_SECRET: string;
	/**
	 * Webhook secret of the `omni-stove-agent` GitHub App: the HMAC-SHA256 key of `X-Hub-Signature-256` on the
	 * App's `workflow_run`, `issues` and `pull_request` events.
	 */
	GITHUB_WEBHOOK_SECRET: string;
	/**
	 * Token of the Notion internal integration that reads Notion pages as materials. Unset means Notion pages
	 * cannot be read; the agent works otherwise.
	 */
	NOTION_TOKEN?: string;
	/** Client ID of the Google OAuth client users link their Google account with, to read Drive materials. */
	GOOGLE_OAUTH_CLIENT_ID?: string;
	/** Client secret of the OAuth client in `GOOGLE_OAUTH_CLIENT_ID`. */
	GOOGLE_OAUTH_CLIENT_SECRET?: string;
	/**
	 * 32 random bytes in base64: the key that encrypts the stored Google refresh tokens and signs the OAuth
	 * `state`. Replacing it makes every linked user link again.
	 */
	GOOGLE_TOKEN_KEY?: string;
	/** Client ID of the freee app users link their freee account with, to file expense applications as themselves. */
	FREEE_OAUTH_CLIENT_ID?: string;
	/** Client secret of the freee app in `FREEE_OAUTH_CLIENT_ID`. */
	FREEE_OAUTH_CLIENT_SECRET?: string;
	/**
	 * 32 random bytes in base64: the key that encrypts the stored freee tokens and signs the OAuth `state`.
	 * Replacing it makes every linked user link again.
	 */
	FREEE_TOKEN_KEY?: string;
	/**
	 * Application (client) ID of the Microsoft Entra app users link their Outlook mailbox with, to have their mail
	 * answered as drafts. Unset means no Outlook mailbox can be linked.
	 */
	MICROSOFT_MAIL_CLIENT_ID?: string;
	/** Client secret of the Entra app in `MICROSOFT_MAIL_CLIENT_ID`. */
	MICROSOFT_MAIL_CLIENT_SECRET?: string;
	/**
	 * 32 random bytes in base64: the key that encrypts the stored Microsoft tokens (`microsoft_links`) and signs the
	 * OAuth `state`. Replacing it makes every linked user link again.
	 */
	MICROSOFT_TOKEN_KEY?: string;
	/**
	 * 32 random bytes in base64: the key that encrypts the stored IMAP passwords (`imap_accounts`). Unset means no IMAP
	 * mailbox can be registered; replacing it makes every one be registered again.
	 */
	IMAP_TOKEN_KEY?: string;
	/**
	 * The IMAP hosts a mailbox may be registered on, separated by commas. Unset or empty means any public host; a
	 * private or loopback address is never allowed.
	 */
	IMAP_ALLOWED_HOSTS?: string;
	/**
	 * Application ID of the app registered on Rakuten Developers, with which `search_hotels` looks up 楽天トラベル's
	 * vacancies. Unset, or without `RAKUTEN_ACCESS_KEY`, means `search_hotels` answers that Rakuten is not set up.
	 */
	RAKUTEN_APPLICATION_ID?: string;
	/** Access key of the Rakuten app in `RAKUTEN_APPLICATION_ID`. */
	RAKUTEN_ACCESS_KEY?: string;
	/**
	 * API key of ホットペッパーグルメ Webサービス, with which `search_restaurants` looks up restaurants. Unset means
	 * `search_restaurants` answers that Hot Pepper is not set up.
	 */
	HOTPEPPER_API_KEY?: string;
	/**
	 * Which service and model draws each use of `generate_image`: `<use>=<provider>:<model>` separated by
	 * commas, with `default` for every use not named (read by `parseImageModels` in src/images/models.ts).
	 * Unset means `generate_image` answers that image generation is not set up.
	 */
	IMAGE_MODELS?: string;
	/** API key of OpenAI, for the `openai` models of `IMAGE_MODELS`. */
	OPENAI_API_KEY?: string;
	/** API key of the Gemini API, for the `gemini` models of `IMAGE_MODELS`. */
	GEMINI_API_KEY?: string;
	/** API key of fal.ai, for the `fal` models of `IMAGE_MODELS`. */
	FAL_KEY?: string;
	/** API key of ModelsLab, for the `modelslab` models of `IMAGE_MODELS`. */
	MODELSLAB_API_KEY?: string;
	/** Personal access token for the Figma REST API. Unset means Figma links cannot be read. */
	FIGMA_TOKEN?: string;
	/** Auth token for the Sentry API, used for the projects named on the channel bindings. Unset means Sentry is not read. */
	SENTRY_TOKEN?: string;
	/**
	 * 32 random bytes in base64: the key that encrypts the values the repos' preview sign-ins type
	 * (`PreviewLoginStore`). Unset means no sign-in can be set or used; replacing it makes every one be set again.
	 */
	PREVIEW_LOGIN_KEY?: string;
	/** API key of xAI. Unset means nothing is asked of xAI's models. */
	XAI_API_KEY?: string;
	/** The xAI model asked with `XAI_API_KEY`. Unset means the default of whatever asks it. */
	XAI_MODEL?: string;
	/**
	 * The origin (`https://host`, without a path) of the Worker that serves the internal pages. Unset means no link
	 * to an internal page is made.
	 */
	PAGES_ORIGIN?: string;
}

/**
 * What started an {@link UnattendedRun}: `schedule`, a `prompt` reminder's time came; `api`, a request to the
 * agent's API.
 */
export type UnattendedTrigger = "schedule" | "api";

/** What an {@link UnattendedRun} is given. */
export interface UnattendedRunInput {
	/** Who asked for the run; it runs with what they may read. */
	requestedBy: ChatUser;
	/** The platform's channel ID the result is posted in. */
	channelId: string;
	/** The Chat SDK thread ID the result is posted to. */
	threadId: string;
	/** What to do, as the user wrote it. */
	prompt: string;
	/** What the previous run of the same prompt returned; `null` for the first run or when it had nothing to tell. */
	previousResult: string | null;
	trigger: UnattendedTrigger;
}

/**
 * Runs a prompt with no one watching the thread, as a `prompt` reminder or an API request does: nothing can be
 * asked back or confirmed on a card, so the run only reads and reports.
 *
 * @returns The text to post, or `null` when there is nothing to tell (for example, nothing changed since
 *   `previousResult`), in which case nothing is posted.
 */
export type UnattendedRun = (
	input: UnattendedRunInput,
) => Promise<string | null>;

/** How to sign in to one repo's preview deployment, as `PreviewLoginStore` keeps it. */
export interface PreviewLogin {
	/** The sign-in page's path on the preview's origin, e.g. `/login`. */
	loginPath: string;
	/** The values to type into the sign-in form, keyed by the CSS selector of each field. */
	fields: Record<string, string>;
	/** The CSS selector of the button that submits the form. */
	submit: string;
	/**
	 * The host the sign-in may be typed into, as `parseLoginHost` returns it: a host as is, or `*.` and a suffix. `null`
	 * on a sign-in set before hosts were asked, whose previews are shot signed out.
	 */
	host: string | null;
}

/**
 * A chat platform the agent may talk on. Matches the Chat SDK adapter name and the thread ID prefix. Only those
 * registered in src/chat/platforms/index.ts are known; `parsePlatform` refuses the others.
 */
export type Platform = "slack" | "teams" | "discord";

/** A user on a chat platform. User IDs are only unique within their platform, so both are always kept. */
export interface ChatUser {
	platform: Platform;
	userId: string;
}

/** A GitHub repository as `owner/name`. */
export type RepoName = `${string}/${string}`;

/** An issue in a repository, as returned after creating it or listing a pull request's closing issues. */
export interface IssueRef {
	repo: RepoName;
	number: number;
	url: string;
}

/**
 * GitHub operations the agent performs, all as the `omni-stove-agent` App.
 *
 * Implemented by `GitHubClient` (src/github/client.ts). Failures are thrown as `GitHubError`
 * (src/github/errors.ts), whose `reason` can be posted to the thread; none of the methods retry.
 */
export interface GitHubOperations {
	/** Creates an issue with the given labels and returns it. */
	createIssue(input: {
		repo: RepoName;
		title: string;
		body: string;
		labels: readonly string[];
	}): Promise<IssueRef>;
	/** Adds a comment to an issue and returns the comment's URL. */
	commentOnIssue(input: {
		repo: RepoName;
		issue: number;
		body: string;
	}): Promise<{ url: string }>;
	/** Adds labels to an issue. Labels already on it are left as they are. */
	addLabels(input: {
		repo: RepoName;
		issue: number;
		labels: readonly string[];
	}): Promise<void>;
	/**
	 * Assigns an issue to `assignees` (GitHub logins), keeping its current assignees. A login that cannot be
	 * assigned in the repository (not a collaborator, for example) is skipped by GitHub without an error.
	 */
	addAssignees(input: {
		repo: RepoName;
		issue: number;
		assignees: readonly string[];
	}): Promise<void>;
	/** Removes a label from an issue. Removing a label that is not on it is not an error. */
	removeLabel(input: {
		repo: RepoName;
		issue: number;
		label: string;
	}): Promise<void>;
	/** Returns where a GitHub Actions run is and, once completed, how it ended. `runId` is its numeric ID. */
	getWorkflowRun(input: {
		repo: RepoName;
		runId: string;
	}): Promise<WorkflowRunState>;
	/** Returns whether an issue is open or closed, why it was closed, its labels and its body. */
	getIssue(input: { repo: RepoName; issue: number }): Promise<IssueState>;
	/**
	 * Tells whether `number` of `repo` is an issue or a pull request, which share one sequence of numbers, so that
	 * a number the user gives without saying which can be taken as the right one. A transferred issue is told by
	 * its new place, as GitHub follows the redirect.
	 *
	 * @throws {GitHubError} With status 404 when neither exists.
	 */
	issueOrPullRequest(input: {
		repo: RepoName;
		number: number;
	}): Promise<"issue" | "pull_request">;
	/** Replaces an issue's body with `body`, leaving its title, state and labels as they are. */
	updateIssueBody(input: {
		repo: RepoName;
		issue: number;
		body: string;
	}): Promise<void>;
	/**
	 * Returns the sub-issues of issue `issue`, in the order GitHub shows them. They may be in other repos.
	 * An issue without sub-issues gives an empty list.
	 */
	listSubIssues(input: { repo: RepoName; issue: number }): Promise<SubIssue[]>;
	/**
	 * Detaches `subIssue` from issue `issue`, leaving the sub-issue itself (its state, labels and body) as it
	 * is. Pass a {@link SubIssue} from {@link listSubIssues}: GitHub identifies it by its `id`, not its number.
	 */
	removeSubIssue(input: {
		repo: RepoName;
		issue: number;
		subIssue: Pick<SubIssue, "id" | "repo" | "number">;
	}): Promise<void>;
	/**
	 * Returns the issues that issue `issue` is marked "blocked by" (GitHub's issue dependencies), open and closed,
	 * in the order GitHub shows them. They may be in other repos. An issue blocked by nothing gives an empty list.
	 */
	listBlockedBy(input: {
		repo: RepoName;
		issue: number;
	}): Promise<LinkedIssue[]>;
	/**
	 * Returns the open pull requests that will close issue `issue` when merged (GitHub's "Development" links:
	 * closing keywords in their body and pull requests linked by hand), oldest link first. They may be in other
	 * repos.
	 */
	listOpenPullRequestsClosing(input: {
		repo: RepoName;
		issue: number;
	}): Promise<PullRequestRef[]>;
	/**
	 * Returns the merged pull requests linked to issue `issue` as closing it (GitHub's "Development" links), with
	 * when each was merged, oldest link first. They may be in other repos. Used to find when a request's work
	 * first reached the default branch.
	 */
	listMergedPullRequestsClosing(input: {
		repo: RepoName;
		issue: number;
	}): Promise<MergedPullRequestRef[]>;
	/**
	 * Closes an issue as `reason` (`completed` if omitted). Closing an issue that is already closed is not an
	 * error; its close reason is then replaced.
	 */
	closeIssue(input: {
		repo: RepoName;
		issue: number;
		reason?: IssueCloseReason;
	}): Promise<void>;
	/**
	 * Returns the issues pull request `pull` will close when merged (GitHub's "Development" links: closing
	 * keywords in its body and issues linked by hand), oldest link first. They may be in other repos.
	 */
	listClosingIssues(input: {
		repo: RepoName;
		pull: number;
	}): Promise<IssueRef[]>;
	/**
	 * Returns the open pull requests in `repo` whose head is commit `sha` (a hex SHA), in the order GitHub lists
	 * them. A commit that is only somewhere in a pull request's history, or only in merged or closed ones, gives an
	 * empty list.
	 */
	pullRequestsOfCommit(repo: RepoName, sha: string): Promise<PullRequestRef[]>;
	/**
	 * Asks the repo's `fix-request.yml` (omni-stove/.github's workflow, `workflow_dispatch`) to have an agent fix
	 * pull request `pull` as `request` says: it merges the base into the PR, resolving the conflicts, fixes, and
	 * pushes, which runs CI and CI Gate again. Returns once GitHub took the dispatch; the run, named
	 * `fix-request #<pull>`, starts shortly after.
	 *
	 * @throws {GitHubError} Also when the PR is closed, its head branch is in another repo (a fork), or the repo
	 *   has no `fix-request.yml`.
	 */
	requestFix(input: {
		repo: RepoName;
		pull: number;
		request: string;
	}): Promise<void>;
	/**
	 * Returns up to `limit` open pull requests of `repo`, most recently updated first, with what tells whether
	 * each is moving or stuck, and how many are open in all.
	 */
	listOpenPullRequests(input: {
		repo: RepoName;
		limit: number;
	}): Promise<{ pulls: OpenPullRequest[]; totalCount: number }>;
	/** Returns open pull request `pull` as {@link listOpenPullRequests} does, or `null` if it is merged or closed. */
	getOpenPullRequest(input: {
		repo: RepoName;
		pull: number;
	}): Promise<OpenPullRequest | null>;
	/**
	 * Returns up to `limit` pull requests of `repo` merged at or after `since` and before `until` (Unix epoch
	 * milliseconds), earliest merged first, and how many were merged in that window in all.
	 */
	listMergedPullRequests(input: {
		repo: RepoName;
		since: number;
		until: number;
		limit: number;
	}): Promise<{ pulls: MergedPullRequest[]; totalCount: number }>;
	/**
	 * Reads the text file at `path` (relative to the repo's root, `/`-separated) on branch `ref`, or on the repo's
	 * default branch without one, as UTF-8. Pass its `sha` to {@link commitFile} to replace it.
	 *
	 * @returns `null` when there is no file at `path` (or the repo is empty, or there is no branch `ref`).
	 * @throws {GitHubError} Also when `path` is a directory, a symlink or a submodule, or has an empty, `.` or `..`
	 *   segment (nothing is sent then).
	 */
	readFile(input: {
		repo: RepoName;
		path: string;
		ref?: string;
	}): Promise<RepoFile | null>;
	/**
	 * Creates branch `branch` at the head of the repo's default branch, and returns the default branch's name and
	 * the commit the new branch starts at.
	 *
	 * @throws {GitHubError} Also when `branch` already exists (status 422).
	 */
	createBranch(input: {
		repo: RepoName;
		branch: string;
	}): Promise<{ base: string; sha: string }>;
	/**
	 * Writes `content` (text, written as UTF-8) to the file at `path` on branch `branch` as one commit with
	 * `message`. `sha` is the blob SHA of the file being replaced, as {@link readFile} returned it, or `null` to
	 * add a file that is not there.
	 *
	 * @returns The new commit's SHA and the written file's blob SHA.
	 * @throws {GitHubError} Also when `sha` is not the file's current blob (status 409), or `null` while the file
	 *   exists (status 422), or `path` is not a safe path as {@link readFile} takes it.
	 */
	commitFile(input: {
		repo: RepoName;
		branch: string;
		path: string;
		content: string;
		message: string;
		sha: string | null;
	}): Promise<{ commitSha: string; blobSha: string }>;
	/**
	 * Opens a pull request from branch `head` of the same repo into the repo's default branch.
	 *
	 * @throws {GitHubError} Also when `head` does not exist, has no commits beyond the default branch, or already
	 *   has an open pull request (status 422).
	 */
	createPullRequest(input: {
		repo: RepoName;
		head: string;
		title: string;
		body: string;
	}): Promise<PullRequestRef>;
	/**
	 * Dispatches the repo's workflow `.github/workflows/<workflow>` (`workflow_dispatch`) on the repo's default
	 * branch with `inputs`. Returns once GitHub took the dispatch; the run starts shortly after.
	 *
	 * @param input `workflow` is the file name, such as `proposer.yml`.
	 * @returns `dispatched`, or `no_workflow` when GitHub answers 404: the repo has no such workflow (its caller
	 *   was not installed) or it does not take `workflow_dispatch`.
	 * @throws {GitHubError} Also when `workflow` is not a bare `.yml` / `.yaml` file name (nothing is sent then).
	 */
	dispatchWorkflow(input: {
		repo: RepoName;
		workflow: string;
		inputs: Record<string, string>;
	}): Promise<"dispatched" | "no_workflow">;
}

/** A text file of a repo, as read by {@link GitHubOperations.readFile}. */
export interface RepoFile {
	path: string;
	/** The file's text, decoded as UTF-8. */
	content: string;
	/** The file's blob SHA, which {@link GitHubOperations.commitFile} takes to replace it. */
	sha: string;
}

/** A workflow run's `status` as GitHub reports it. Only `completed` means the run is over. */
export type WorkflowRunStatus =
	| "requested"
	| "queued"
	| "pending"
	| "waiting"
	| "in_progress"
	| "completed";

/** How a completed workflow run ended, as GitHub reports it. */
export type WorkflowRunConclusion =
	| "success"
	| "failure"
	| "cancelled"
	| "skipped"
	| "neutral"
	| "timed_out"
	| "action_required"
	| "stale"
	| "startup_failure";

/** A GitHub Actions run, as read by {@link GitHubOperations.getWorkflowRun}. */
export interface WorkflowRunState {
	repo: RepoName;
	runId: string;
	status: WorkflowRunStatus;
	/** `null` until `status` is `completed`. */
	conclusion: WorkflowRunConclusion | null;
	/** The latest attempt (`run_attempt`), which `status` and `conclusion` describe; a re-run raises it. */
	runAttempt: number;
	/** The run's page on github.com. */
	url: string;
}

/** A GitHub Actions artifact of a run, as listed by `GitHubClient.listRunArtifacts`. */
export interface RunArtifact {
	/** GitHub's artifact ID, for `GitHubClient.downloadArtifact`. */
	id: number;
	name: string;
	/** When it was uploaded, in Unix epoch milliseconds. */
	createdAt: number;
	/** Past its retention, when it can no longer be downloaded. */
	expired: boolean;
}

/** Why an issue was closed. */
export type IssueCloseReason = "completed" | "not_planned" | "duplicate";

/** An issue's state, as read by {@link GitHubOperations.getIssue}. */
export interface IssueState {
	repo: RepoName;
	number: number;
	title: string;
	state: "open" | "closed";
	/** `null` while open, and for issues closed before GitHub recorded reasons. */
	closeReason: IssueCloseReason | null;
	/** Label names. */
	labels: string[];
	/** The body as Markdown; `""` for an issue without one. */
	body: string;
	url: string;
}

/** A sub-issue of an issue, as read by {@link GitHubOperations.listSubIssues}. */
export interface SubIssue extends IssueRef {
	/** GitHub's ID for the issue (not its number), which {@link GitHubOperations.removeSubIssue} needs. */
	id: number;
	title: string;
	state: "open" | "closed";
	/** `null` while open, and for issues closed before GitHub recorded reasons. */
	closeReason: IssueCloseReason | null;
	/** Label names. */
	labels: string[];
}

/** An issue linked to another one, as read by {@link GitHubOperations.listBlockedBy}. */
export interface LinkedIssue extends IssueRef {
	state: "open" | "closed";
}

/**
 * A pull request, as read by {@link GitHubOperations.listOpenPullRequestsClosing} and
 * {@link GitHubOperations.pullRequestsOfCommit}.
 */
export interface PullRequestRef {
	repo: RepoName;
	number: number;
	url: string;
}

/** A merged pull request, as read by {@link GitHubOperations.listMergedPullRequestsClosing}. */
export interface MergedPullRequestRef extends PullRequestRef {
	/** When it was merged, in Unix epoch milliseconds. */
	mergedAt: number;
}

/** A merged pull request as read by {@link GitHubOperations.listMergedPullRequests}. */
export interface MergedPullRequest {
	repo: RepoName;
	number: number;
	title: string;
	url: string;
	/** `null` for a deleted account. */
	author: string | null;
	/** Unix epoch milliseconds. */
	mergedAt: number;
}

/**
 * An open pull request as read by {@link GitHubOperations.listOpenPullRequests}, with GitHub's own values and
 * CI Gate's last word on it. Whether it is stuck is decided in src/pulls/status.ts.
 */
export interface OpenPullRequest {
	repo: RepoName;
	number: number;
	title: string;
	url: string;
	/** `null` for a deleted account. */
	author: string | null;
	/** The GitHub logins assigned to it, at most 10. */
	assignees: string[];
	/**
	 * The GitHub logins asked to review it, then those who have reviewed it (at most 10 of each), without
	 * duplicates. Teams and bots are left out, as they cannot be mentioned in chat.
	 */
	reviewers: string[];
	draft: boolean;
	/** The head branch is in another repo (a fork), where the App cannot push. */
	crossRepository: boolean;
	/** `unknown` while GitHub is still computing it, which it does lazily after a push to either branch. */
	mergeable: "mergeable" | "conflicting" | "unknown";
	/** `null` when the base branch requires no review. */
	reviewDecision: "approved" | "changes_requested" | "review_required" | null;
	/** The combined state of the head commit's checks and statuses; `null` when it has none. */
	checks: "success" | "failure" | "pending" | null;
	/** The head commit's SHA. */
	headSha: string;
	/** When the head commit was committed, Unix epoch milliseconds. */
	headCommittedAt: number;
	/**
	 * CI Gate's latest comment that it left the PR for a person, and when it was last written (Unix epoch
	 * milliseconds); `null` when it wrote none among the PR's recent comments.
	 */
	stalled: { stall: PullRequestStall; at: number } | null;
	/** A `fix-request.yml` run for this PR is queued or running ({@link GitHubOperations.requestFix}). */
	fixRequested: boolean;
	/** Unix epoch milliseconds. */
	updatedAt: number;
}

/** A registered user: only they may make requests and answer questions. */
export interface RegisteredUser extends ChatUser {
	githubLogin: string;
	/**
	 * Who registered them: themselves when they registered on their own; `null` for users seeded from the
	 * `INITIAL_USERS` secret before it was removed.
	 */
	registeredBy: ChatUser | null;
	/** Unix epoch milliseconds. */
	createdAt: number;
}

/**
 * Registration of chat users and their GitHub login, backed by D1's `user_links`.
 *
 * It only stores records; who may register whom is decided in src/users/access.ts, which callers go through.
 */
export interface UserRegistry {
	/** Returns the registered user, or `null` if they are not registered. */
	find(user: ChatUser): Promise<RegisteredUser | null>;
	/**
	 * Returns the users of `platform` registered with any of `githubLogins`, compared case-insensitively. A login
	 * may be linked from several users, so it may give more than one.
	 */
	findByGitHubLogins(input: {
		platform: Platform;
		githubLogins: readonly string[];
	}): Promise<RegisteredUser[]>;
	/**
	 * Registers `user` with `githubLogin`, or changes the login of an already registered user (keeping who
	 * registered them and when), and returns the stored record.
	 *
	 * @throws If `registeredBy` is someone other than `user` and is not registered at the time of the write.
	 */
	register(input: {
		user: ChatUser;
		githubLogin: string;
		registeredBy: ChatUser;
	}): Promise<RegisteredUser>;
	/**
	 * Removes `user`'s registration on behalf of `unregisteredBy`, only if `unregisteredBy` is a different user
	 * who is registered at the time of the write. So the last registered user is never removed, even when two
	 * users unregister each other at once.
	 *
	 * @returns `false`, removing nothing, if `user` is not registered, `unregisteredBy` is not registered or is
	 *   `user`.
	 */
	unregister(input: {
		user: ChatUser;
		unregisteredBy: ChatUser;
	}): Promise<boolean>;
}

/**
 * One channel binding as read from D1's `channel_bindings`, before `validateChannelsConfig` checks it.
 *
 * `platform` is a plain string because the column is.
 */
export interface ChannelBindingEntry {
	/** Should be a {@link Platform}. */
	platform: string;
	/** The platform's channel ID (Slack: `C…`; Teams: `19:…@thread.tacv2`, colons included). */
	channelId: string;
	/** A {@link RepoName}. */
	repo: string;
	/** The Sentry project that reports the repo's errors. Omitted when the repo has none. */
	sentry?: SentryProject;
	/**
	 * Should be a {@link Locale}: the language of the channel's own posts (the lists of pull requests), and of a
	 * thread in it whose first post does not tell its language. Omitted for Japanese.
	 */
	locale?: string;
}

/** A {@link ChannelBindingEntry} that `validateChannelsConfig` accepted: requests in this channel go to this repo. */
export interface ChannelBinding extends ChannelBindingEntry {
	platform: Platform;
	locale?: Locale;
}

/** A Sentry project, by the slugs of its organization and of itself. */
export interface SentryProject {
	org: string;
	project: string;
}

/** Every channel binding, before `validateChannelsConfig` checks them. */
export interface ChannelsFile {
	channels: ChannelBindingEntry[];
}

/** Every channel binding, once `validateChannelsConfig` accepted them. */
export interface ChannelsConfig {
	channels: ChannelBinding[];
}

/** Finds the repo that a channel's requests are filed in. */
export interface ChannelResolver {
	/** Returns the channel's repo, or `null` if the channel is not bound to one (the request is then refused). */
	resolve(channel: { platform: Platform; channelId: string }): RepoName | null;
}

/** A request's status in its thread. */
export type RequestStatus =
	/** The planner is running on the parent issue. */
	| "planning"
	/** The planner returned questions that are not all answered yet. */
	| "waiting"
	/** The planner filed the issues. */
	| "filed"
	| "cancelled";

/** A request made in a thread, as stored in the thread Agent's `requests` table. */
export interface RequestRecord {
	id: number;
	repo: RepoName;
	/** The parent issue; `null` until it has been created. */
	issueNumber: number | null;
	status: RequestStatus;
	/** The requester left every question to the agent, so the recommended options are taken without asking. */
	delegateAll: boolean;
	requestedBy: ChatUser;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** Unix epoch milliseconds. */
	updatedAt: number;
}

/** A request's reminders being held back, as stored on its row of the thread Agent's `requests` table. */
export interface ReminderPause {
	/** Unix epoch milliseconds. */
	since: number;
	/**
	 * Unix epoch milliseconds, already moved into business hours: the one reminder of a postponement is sent then,
	 * and the reminders due after it are sent as planned. `null` when stopped until the pause is lifted.
	 */
	until: number | null;
}

/** A question the planner asks, as in its result. */
export type PlannerQuestion = PlannerResult["questions"][number];

/** One choice of a {@link PlannerQuestion}. */
export type PlannerOption = PlannerQuestion["options"][number];

/**
 * An answer as given by a user.
 *
 * - `option`: they pressed a choice's button, or the LLM mapped their reply onto a choice.
 * - `text`: their reply fits none of the choices; the LLM's structured reading of it.
 * - `delegated`: they pressed "任せる"; it is recorded as the recommended option.
 */
export type QuestionAnswer =
	| { kind: "option"; optionId: string }
	| { kind: "text"; text: string }
	| { kind: "delegated" };

/** A question with its answer, as stored in the thread Agent's `questions` table. */
export interface QuestionRecord {
	requestId: number;
	questionId: string;
	question: string;
	options: PlannerOption[];
	recommended: string;
	/** Unix epoch milliseconds. */
	askedAt: number;
	answer: {
		/** The chosen option; for a delegated answer, the recommended one. `null` for a free-text answer. */
		optionId: string | null;
		/** The free-text answer; `null` when an option was chosen. */
		text: string | null;
		answeredBy: ChatUser;
		/** The user left this question to the agent. */
		delegated: boolean;
		/** Unix epoch milliseconds. */
		answeredAt: number;
	} | null;
}

/**
 * Records a request's questions and their answers in the thread Agent's SQLite.
 *
 * Synchronous, like Durable Object storage, so that a caller can check a request's status and write answers
 * without another event of the thread running in between.
 */
export interface QuestionLog {
	/**
	 * Stores the planner's latest questions for a request and returns them in the planner's order.
	 *
	 * A question whose ID is already stored keeps its answer, unless its chosen option is gone from the new
	 * options; its text, options, recommendation and position are replaced. Stored questions missing from
	 * `questions` are deleted: their answers were already posted to the parent issue.
	 *
	 * @throws {QuestionError} If question IDs repeat, a question has no options, option IDs repeat, or the
	 *   recommendation is not one of the options.
	 */
	record(
		requestId: number,
		questions: readonly PlannerQuestion[],
	): QuestionRecord[];
	/**
	 * Records `answer` by `answeredBy`, replacing an earlier answer, and returns the stored question.
	 *
	 * @throws {QuestionError} If the question does not exist, `optionId` is not one of its options, or the
	 *   text is blank.
	 */
	answer(input: {
		requestId: number;
		questionId: string;
		answer: QuestionAnswer;
		answeredBy: ChatUser;
	}): QuestionRecord;
	/** Returns the request's questions in the planner's order. */
	list(requestId: number): QuestionRecord[];
}

/**
 * What a decision card asks the user to decide: an issue-worker result's `needs_decision` with the result's
 * `label` as `resume_label`, or the agent's fixed choices for CI Gate's `autofix_given_up`
 * (src/decisions/ci-gate.ts).
 */
export type NeedsDecision = Omit<IssueWorkerDecision, "options"> & {
	options: DecisionOption[];
	/** Removed from and re-added to the issue once decided, which resumes the worker. */
	resume_label: string;
};

/** One choice of a {@link NeedsDecision}. */
export type DecisionOption = IssueWorkerDecision["options"][number];

/**
 * What a decision was asked from.
 *
 * - `issue-worker`: the worker's own `needs_decision`.
 * - `ci-gate`: CI Gate gave up its autofix (`autofix_given_up`); the agent asks with fixed choices.
 * - `no-change`: the worker ended without changing anything and commented why on the issue; the agent asks
 *   whether to close the issue, or what to do instead (src/decisions/github-asks.ts).
 * - `stuck-pr`: CI Gate commented on the PR that its autofix gave up or that it could not resolve a conflict;
 *   the agent asks whether to run the autofix again or take the PR over by hand.
 */
export type DecisionOrigin =
	| "issue-worker"
	| "ci-gate"
	| "no-change"
	| "stuck-pr";

/**
 * Why CI Gate left a PR for a person, read from its comment on the PR.
 *
 * - `fix_gave_up`: its autofix kept failing to fix CI or the review comments, and stopped.
 * - `conflict`: the PR conflicts with its base, and CI Gate could not resolve it.
 */
export type PullRequestStall = "fix_gave_up" | "conflict";

/**
 * An answer to a {@link NeedsDecision}, in the same forms as a {@link QuestionAnswer}. `delegated` is only
 * possible when the decision has a recommendation.
 */
export type DecisionAnswer = QuestionAnswer;

/** A `needs_decision` ask with its answer, as stored in the thread Agent's `decisions` table. */
export interface DecisionRecord {
	id: number;
	/** The request whose issue it is; its requester is the one reminded. */
	requestId: number;
	repo: RepoName;
	issueNumber: number;
	/** The PR the worker opened; the decision is commented there when present, else on the issue. */
	prNumber: number | null;
	/** The run that asked. A thread holds one decision per attempt of a run. */
	runId: string;
	origin: DecisionOrigin;
	reason: string;
	options: DecisionOption[];
	/** `null` when the worker recommended nothing; the card then has no "任せる". */
	recommended: string | null;
	/** Removed from and re-added to the issue once decided, which resumes the worker. */
	resumeLabel: string;
	/** Unix epoch milliseconds. */
	askedAt: number;
	/** The chat message ID of the decision's card; `null` until it has been posted. */
	cardMessageId: string | null;
	/** Reminders sent so far for this decision. */
	remindersSent: number;
	/** How far handing the answer back to GitHub got; `pending` until decided. */
	resume: DecisionResume;
	/** The comment that wrote the answer down on the PR or issue; `null` until it has been posted. */
	commentUrl: string | null;
	answer: {
		/** The chosen option; for a delegated answer, the recommended one. `null` for a free-text answer. */
		optionId: string | null;
		/** The free-text answer; `null` when an option was chosen. */
		text: string | null;
		decidedBy: ChatUser;
		/** The user left this decision to the agent. */
		delegated: boolean;
		/** Unix epoch milliseconds. */
		decidedAt: number;
	} | null;
}

/**
 * How far a decided {@link DecisionRecord} got in being handed back to GitHub.
 *
 * - `pending`: not decided yet.
 * - `resuming`: decided; the comment and the relabelling are under way. Left so for long, it was cut off, and
 *   「送り直す」 tries again.
 * - `failed`: a GitHub write failed; 「送り直す」 tries again.
 * - `resumed`: the answer is commented and the resume label was put on again.
 */
export type DecisionResume = "pending" | "resuming" | "failed" | "resumed";

/**
 * Records `needs_decision` asks and their answers in the thread Agent's SQLite (`decisions`).
 *
 * Synchronous, like {@link QuestionLog}, so that a caller can check whether a decision is still open and write
 * its answer without another event of the thread running in between.
 */
export interface DecisionLog {
	/**
	 * Stores the ask of attempt `runAttempt` of run `runId` and returns it. If that attempt's ask is already stored
	 * (the notification was delivered twice), returns the stored one unchanged; a re-run's later attempt is a new
	 * ask.
	 *
	 * @throws If the options are empty, option IDs repeat, or the recommendation is not one of the options.
	 */
	record(input: {
		requestId: number;
		repo: RepoName;
		issueNumber: number;
		prNumber: number | null;
		runId: string;
		runAttempt: number;
		origin: DecisionOrigin;
		decision: NeedsDecision;
	}): DecisionRecord;
	/**
	 * Remembers `label` as the label that started issue-worker on `repo`#`issueNumber` in run `runId`, so that a
	 * CI Gate decision on the issue's PR, whose result names no label, can resume the worker. A result of an
	 * older run (a smaller run ID) than the one remembered is ignored, as results may arrive out of order.
	 */
	noteWorkerLabel(input: {
		repo: RepoName;
		issueNumber: number;
		runId: string;
		label: string;
	}): void;
	/** Returns the label remembered by {@link noteWorkerLabel} for the issue, or `null` if none was. */
	workerLabel(repo: RepoName, issueNumber: number): string | null;
	/**
	 * Records `answer` by `decidedBy`, moves the decision to `resuming` and returns it. Only an open decision
	 * can be answered, since answering resumes the worker.
	 *
	 * @throws If the decision does not exist or is already decided, `optionId` is not one of its options, the
	 *   text is blank, or it is delegated without a recommendation.
	 */
	decide(input: {
		id: number;
		answer: DecisionAnswer;
		decidedBy: ChatUser;
	}): DecisionRecord;
	/**
	 * Moves a `failed` decision back to `resuming`, so that only one retry runs at a time. A decision `resuming`
	 * for longer than `STALE_RESUMING_MS` (src/decisions/store.ts) is taken as well: the call that moved it there
	 * was cut off without settling it.
	 *
	 * @returns The decision, or `null` if it is neither `failed` nor long `resuming` (another retry claimed it, or
	 *   it resumed).
	 */
	claimResume(id: number): DecisionRecord | null;
	/** Remembers the URL of the comment that wrote the answer down, so that a retry does not post it again. */
	noteComment(id: number, url: string): void;
	/** Ends a `resuming` decision as `resumed` (`ok`) or `failed`, and returns it. */
	settleResume(id: number, ok: boolean): DecisionRecord;
	/** Remembers the chat message of the decision's card, so that it can be redrawn once decided. */
	rememberCard(id: number, messageId: string): void;
	/** Counts one more reminder sent for the decision and returns it. */
	noteReminder(id: number): DecisionRecord;
	/** Returns the decision, or `null` if there is none with that ID. */
	find(id: number): DecisionRecord | null;
	/** Returns the decisions not answered yet, oldest first. */
	open(): DecisionRecord[];
}

/** A workflow whose runs are tracked from labelling to finish, by the `run-name` its caller sets. */
export type RunWorkflow = "planner" | "issue-worker";

/**
 * Where a tracked run is.
 *
 * - `expected`: the agent labelled the issue (`issues.labeled` by the App) and waits for the run to start.
 * - `running`: `workflow_run.requested` or `in_progress` arrived, or the issue-worker's result before either of
 *   them.
 * - `finished`: `workflow_run.completed` arrived, or the reconciliation found the run over on GitHub.
 */
export type RunStatus = "expected" | "running" | "finished";

/** A planner or issue-worker run, as stored in D1's `runs`. */
export interface RunRecord {
	id: number;
	repo: RepoName;
	issueNumber: number;
	workflow: RunWorkflow;
	/** GitHub Actions' run ID; `null` while `expected`. */
	runId: string | null;
	status: RunStatus;
	/** Unix epoch milliseconds. `null` for a run started by a label the agent did not set. */
	labeledAt: number | null;
	/** Unix epoch milliseconds. `null` until started, and for a finished run whose `run_started` was lost. */
	startedAt: number | null;
	/** Unix epoch milliseconds. `null` until finished. */
	finishedAt: number | null;
	/**
	 * `workflow_run.display_title` (the caller's `run-name`, e.g. `issue-worker #12`). `null` while `expected`
	 * and for runs recorded from a notification.
	 */
	displayTitle: string | null;
	/** `workflow_run.run_attempt`, which a re-run raises. `null` while `expected` and for notified runs. */
	runAttempt: number | null;
	/** How the run ended, from `workflow_run.completed`. `null` until then, and for notified runs. */
	conclusion: WorkflowRunConclusion | null;
	/**
	 * Unix epoch milliseconds when the reconciliation told the thread that this `expected` run has not started.
	 * `null` otherwise; relabelling the issue or the run starting clears it.
	 */
	stalledAt: number | null;
}

/** An event that moves a run along in {@link RunLedger}. */
export interface RunProgress {
	repo: RepoName;
	issueNumber: number;
	workflow: RunWorkflow;
	/** GitHub Actions' run ID (`workflow_run.id`, `github.run_id`). */
	runId: string;
	/** `workflow_run.run_attempt`. Omitted by results, which do not know it. */
	runAttempt?: number;
	/** `workflow_run.display_title`. Omitted by results. */
	displayTitle?: string;
}

/**
 * The ledger of planner and issue-worker runs in D1's `runs`, which decides whether the reconciliation has to
 * run. Every write is idempotent, as events may be delivered more than once and out of order.
 */
export interface RunLedger {
	/**
	 * Records that the agent labelled `repo`#`issueNumber` and waits for `workflow` to start. An issue already
	 * waiting for the same workflow keeps its row with `labeledAt` moved to now.
	 */
	expect(input: {
		repo: RepoName;
		issueNumber: number;
		workflow: RunWorkflow;
	}): Promise<RunRecord>;
	/**
	 * Records that `runId` started (`workflow_run.requested` / `in_progress`, or an issue-worker result): the issue's `expected` row for the workflow becomes `running`, or a new `running` row is
	 * made if there is none. A running row only takes `runAttempt` and `displayTitle`. A finished run is returned
	 * unchanged, unless `runAttempt` is later than its own (a re-run), which makes it `running` again.
	 */
	start(input: RunProgress): Promise<RunRecord>;
	/**
	 * Records the end of `runId` (`workflow_run.completed` with its `conclusion`, or found over by the
	 * reconciliation). A run whose start was not recorded is matched to the issue's `expected` row,
	 * or made `finished` directly. A finished run is returned unchanged unless `runAttempt` is later than its own,
	 * and a running one unless `runAttempt` is earlier than its own.
	 */
	finish(
		input: RunProgress & { conclusion?: WorkflowRunConclusion },
	): Promise<RunRecord>;
	/** Returns the run with GitHub Actions' run ID `runId`, or `null` if none is recorded. */
	find(runId: string): Promise<RunRecord | null>;
	/**
	 * Returns the runs the reconciliation looks at, oldest first: `running` ones, and `expected` ones not yet told
	 * as not started. The reconciliation stops when empty.
	 */
	active(): Promise<RunRecord[]>;
	/** Returns how many runs {@link active} lists, for deciding whether to schedule the reconciliation. */
	activeCount(): Promise<number>;
	/**
	 * Records that the thread is told the `expected` run `id` has not started, which takes it out of
	 * {@link active}. `labeledAt` is the label time the reconciliation saw, so that a relabel in between wins.
	 *
	 * @returns The row, or `null` if it has moved on meanwhile (started, relabelled, or already marked), in which
	 *   case nothing is to be told.
	 */
	markStalled(input: {
		id: number;
		labeledAt: number;
	}): Promise<RunRecord | null>;
}

/** Finds the runs in flight on an issue, for the tools that look at or restart its worker. */
export interface IssueRunLookup {
	/**
	 * Returns the runs on `repo`#`issueNumber` that {@link RunLedger.active} would list (`running` ones, and
	 * `expected` ones not yet told as not started), oldest first. `repo` is matched case-insensitively.
	 */
	activeOn(input: { repo: string; issueNumber: number }): Promise<RunRecord[]>;
}

/** Which issue of a request an issue is. */
export type IssueKind =
	/** The request's parent issue, labelled itself when the plan has no children. */
	| "parent"
	| "child"
	/** The child left to the user, handed over when every other child is closed. */
	| "manual";

/** The thread an issue belongs to, found from D1's `issue_links` (children) or `threads` (parent). */
export interface IssueThreadLink {
	repo: RepoName;
	issueNumber: number;
	/** The Chat SDK thread ID. */
	threadId: string;
	/** The request's parent issue; the issue itself when `kind` is `parent`. */
	parentIssueNumber: number;
	kind: IssueKind;
}

/** Finds the thread a notification's issue belongs to, and records the children when the planner files them. */
export interface IssueThreadLookup {
	/**
	 * Records the issues filed for `parentIssueNumber` in `threadId`. An issue already linked is moved to
	 * the new thread and parent, so that a re-plan that adopts an existing issue takes it over.
	 */
	link(input: {
		threadId: string;
		repo: RepoName;
		parentIssueNumber: number;
		issues: readonly { issueNumber: number; kind: "child" | "manual" }[];
	}): Promise<void>;
	/**
	 * Returns the thread of `repo`#`issueNumber`, matching `repo` case-insensitively: a linked child or
	 * manual issue, or else a parent issue in `threads`. `null` if the agent did not file the issue.
	 */
	find(input: {
		repo: string;
		issueNumber: number;
	}): Promise<IssueThreadLink | null>;
	/** Returns the children and the manual issue of a parent, in issue number order. */
	children(input: {
		repo: string;
		parentIssueNumber: number;
	}): Promise<IssueThreadLink[]>;
}

/** Forgets issues of a request that are no longer part of its plan, over D1's `issue_links`. */
export interface IssueUnlinker {
	/**
	 * Removes the link of `repo`#`issueNumber` (matched case-insensitively) to parent `parentIssueNumber`, so that
	 * its events no longer reach the thread, it is no longer among the parent's children, and the reconciliation
	 * no longer checks it as a manual issue. An issue not linked to that parent is left as it is.
	 */
	unlink(input: {
		repo: RepoName;
		parentIssueNumber: number;
		issueNumber: number;
	}): Promise<void>;
}

/**
 * The manual issues the reconciliation checks for having been closed on GitHub, over D1's `issue_links`. A manual
 * issue is checked until its parent issue is found closed.
 */
export interface ManualIssueWatch {
	/** Returns the manual issues whose parent issue has not been found closed yet, in repo and number order. */
	unsettled(): Promise<IssueThreadLink[]>;
	/** Records that the parent of manual issue `repo`#`issueNumber` is closed, so that it is not checked again. */
	settle(input: { repo: RepoName; issueNumber: number }): Promise<void>;
}

/**
 * Where a completion handed to the user is.
 *
 * - `offered`: the card with 「完了にする」 is out, waiting for a registered user to press it.
 * - `closing`: someone pressed it and the manual and parent issues are being closed.
 * - `completed`: the issues are closed; for a request without children, its parent issue closed by itself.
 */
export type HandoverStatus = "offered" | "closing" | "completed";

/** The completion of a request handed to the user, as stored in the thread Agent's `handovers` table. */
export interface HandoverRecord {
	id: number;
	repo: RepoName;
	parentIssueNumber: number;
	/** The issue left to the user; `null` when the plan has none (or no children at all). */
	manualIssueNumber: number | null;
	status: HandoverStatus;
	/** Unix epoch milliseconds. */
	offeredAt: number;
	/** The chat message ID of the handover's card; `null` until it has been posted. */
	cardMessageId: string | null;
	/** Who pressed 「完了にする」; `null` until pressed, and for a parent issue that closed by itself. */
	completedBy: ChatUser | null;
	/**
	 * The current requester of the thread's request with this parent issue, whom the card is addressed to; read
	 * with the handover, so it follows a hand-over of the request. `null` if the thread has no such request.
	 */
	requestedBy: ChatUser | null;
	/** Unix epoch milliseconds; `null` until `completed`. */
	completedAt: number | null;
}

/** A message with screenshots stored in the `SNAPSHOTS` bucket, as `ProgressPost` and {@link ThreadPost} carry it. */
export interface ScreenshotsPost {
	kind: "screenshots";
	text: string;
	/** `key` is each image's key in the `SNAPSHOTS` bucket, and `path` the page it shows on the site that was shot. */
	images: { path: string; key: string }[];
}

/**
 * The card of an image request that waits for its details (build it with `imageRequestCard(request, …)`); remember
 * the posted message with `ThreadSession.rememberImageCard`.
 */
export interface ImageRequestPost {
	kind: "image_request";
	request: ImageRequestRecord;
}

/** A message with the images `generate_image` made, as {@link ThreadPost} carries it. */
export interface GeneratedImagesPost {
	kind: "images";
	/** What was drawn, by which the thread remembers the images (`ThreadSession.rememberImages`). */
	use: ImageUse;
	caption: string;
	/** `data` is each image's bytes, and `filename` the name it is uploaded as. */
	images: { data: Uint8Array; filename: string; mimeType: string }[];
	/**
	 * The request the images were drawn for, whose `redrawCard` is posted under them and remembered with
	 * `ThreadSession.rememberImageCard`; left out for none.
	 */
	request?: ImageRequestRecord;
}

/**
 * Something to post to the thread, as plain data so that it can cross the sub-agent RPC boundary. The thread's
 * notifications return these, and so may a conversation's tools (as `posts` in their output).
 *
 * - `markdown`: a message in Markdown.
 * - `questions`: the question card of `request` (build it with `questionCard(request, questions)`); remember the
 *   posted message with `ThreadSession.rememberCard`.
 * - `decision`: the card of a `needs_decision` (build it with `decisionCard(decision)`); remember the posted
 *   message with `ThreadSession.rememberDecisionCard`.
 * - `handover`: the card handing a request's completion over (build it with `handoverCard(handover, threadId, locale)`). A
 *   handover whose card is already in the thread (`cardMessageId`) has that card redrawn; otherwise the posted
 *   message is remembered with `ThreadSession.rememberHandoverCard`.
 * - `pull_requests`: the card listing a repo's open pull requests (see {@link PullRequestsPost}).
 * - `screenshots`: a message in Markdown with the images stored under `images[].key` in the `SNAPSHOTS` bucket
 *   attached (see {@link ScreenshotsPost}).
 * - `images`: the generated images in `images[].data`, posted without text, and the card to draw them again (see
 *   {@link GeneratedImagesPost}).
 * - `image_request`: the card asking for an image request's details (see {@link ImageRequestPost}).
 * - `booking`: the card of a booking (build it with `bookingCard(booking)`). A booking whose card is already in
 *   the thread (`cardMessageId`) has that card redrawn; otherwise the posted message is remembered with
 *   `ThreadSession.rememberBookingCard`.
 * - `meeting`: the card of a meeting proposal (build it with `meetingCard(proposal, locale, notes)`); remember the
 *   posted message with `ThreadSession.rememberMeetingCard`.
 * - `calendar_change`: the card of a proposed change to a calendar event (build it with
 *   `calendarChangeCard(change, locale)`); remember the posted message with `ThreadSession.rememberCalendarChangeCard`.
 */
export type ThreadPost =
	| { kind: "markdown"; text: string }
	| { kind: "questions"; request: RequestRecord; questions: QuestionRecord[] }
	| { kind: "decision"; decision: DecisionRecord }
	| { kind: "handover"; handover: HandoverRecord }
	| PullRequestsPost
	| ScreenshotsPost
	| GeneratedImagesPost
	| ImageRequestPost
	| BookingPost
	| MeetingPost
	| MeetingPrepPost
	| CalendarChangePost
	| PreviewLoginPost;

/**
 * A sign-in `preview_login` was asked for with `set`, posted as `previewLoginCard(post.draft)`, whose button opens the
 * modal in which its values are typed.
 */
export interface PreviewLoginPost {
	kind: "preview_login";
	draft: PreviewLoginDraft;
}

/**
 * The open pull requests of a repo as `list_pull_requests` read them, posted as `pullRequestsCard(post)`, which
 * offers 「修正をやり直す」 on those stuck.
 */
export interface PullRequestsPost {
	kind: "pull_requests";
	repo: RepoName;
	pulls: OpenPullRequest[];
	/** How many are open in all; more than `pulls.length` when some were left out. */
	totalCount: number;
}

/** What an issue-worker run asks the user to decide, as in issue-worker-result.schema.json. */
export type IssueWorkerDecision = NonNullable<
	IssueWorkerResult["needs_decision"]
>;

/** How CI Gate left a pull request, as in ci-gate-result.schema.json. */
export type CiGateOutcome = CiGateResult["outcome"];

/**
 * A post-json envelope (`POST /webhooks/results`) whose `kind` is one the agent takes and whose `result` has been
 * checked against that kind's schema. `result` is `null` when the job ended before returning one; `job_result`
 * then tells how it ended. `run_attempt` is the run's attempt as the sender's OIDC token says (the body does not
 * carry it); absent, it counts as the first.
 */
export type WorkflowResultEnvelope =
	| (Omit<PostJsonEnvelope, "kind" | "result"> & {
			kind: "issue-worker";
			result: IssueWorkerResult | null;
			run_attempt?: number;
	  })
	| (Omit<PostJsonEnvelope, "kind" | "result"> & {
			kind: "ci-gate";
			result: CiGateResult | null;
			run_attempt?: number;
	  });

/** An envelope `kind` the agent takes. Envelopes of other kinds are refused. */
export type ResultKind = WorkflowResultEnvelope["kind"];

/** Hands a workflow's result to the Agent of the thread its issue belongs to. */
export interface ResultReceiver {
	/**
	 * Delivers `envelope` about `issue` to the thread `issue.threadId`. A CI Gate result names only its PR, so the
	 * caller resolves the issues the PR closes and delivers it once per issue. Resolves once the thread has taken
	 * it; a rejection makes the result webhook answer 500 so that the sender can retry. The same envelope may be
	 * delivered again, and before or after the GitHub events of the same run.
	 */
	receiveResult(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): Promise<void>;
}

/** Fields every {@link ThreadGitHubEvent} carries. */
interface ThreadGitHubEventBase {
	/** `X-GitHub-Delivery`: kept by GitHub across redeliveries, so a thread can drop an event it already took. */
	deliveryId: string;
	repo: RepoName;
	issueNumber: number;
}

/**
 * A GitHub App event (`POST /webhooks/github`) that a thread acts on, after the ingress has matched it to an issue.
 *
 * - `run_finished`: `workflow_run.completed` of a planner or issue-worker run, matched by its `display_title`.
 *   The start is not delivered: threads do not show it.
 * - `issue_closed`: `issues.closed`.
 * - `pull_request_merged`: `pull_request.closed` of a merged PR, once per issue the PR closes.
 * - `preview_ready`: a preview deployment of commit `sha`, the head of open PR `prNumber`, succeeded at
 *   `environmentUrl`; once per issue the PR closes.
 * - `worker_no_change`: issue-worker commented on the issue that run `runId` changed nothing, with the
 *   agent's `message` saying why.
 * - `pull_request_stalled`: CI Gate commented on PR `prNumber` that run `runId` left it for a person, or a merge
 *   into its base left it conflicting (`runId` `conflict-<head SHA>`, `runUrl` the PR's page); once per issue the
 *   PR closes.
 */
export type ThreadGitHubEvent =
	| (ThreadGitHubEventBase & {
			kind: "run_finished";
			workflow: RunWorkflow;
			runId: string;
			runAttempt: number;
			runUrl: string;
			conclusion: WorkflowRunConclusion;
	  })
	| (ThreadGitHubEventBase & {
			kind: "issue_closed";
			closeReason: IssueCloseReason | null;
	  })
	| (ThreadGitHubEventBase & {
			kind: "pull_request_merged";
			prNumber: number;
			prUrl: string;
	  })
	| (ThreadGitHubEventBase & {
			kind: "preview_ready";
			prNumber: number;
			prUrl: string;
			sha: string;
			environmentUrl: string;
	  })
	| (ThreadGitHubEventBase & {
			kind: "worker_no_change";
			runId: string;
			runUrl: string;
			message: string;
	  })
	| (ThreadGitHubEventBase & {
			kind: "pull_request_stalled";
			prNumber: number;
			stall: PullRequestStall;
			runId: string;
			runUrl: string;
	  });

/** Hands a GitHub App event to the Agent of the thread its issue belongs to. */
export interface GitHubEventReceiver {
	/**
	 * Delivers `event` about `issue` to the thread `issue.threadId`. Resolves once the thread has taken it; a
	 * rejection makes the GitHub webhook answer 500 so that GitHub marks the delivery failed. The event may arrive
	 * before or after the workflow's result.
	 */
	receiveGitHubEvent(
		issue: IssueThreadLink,
		event: ThreadGitHubEvent,
	): Promise<void>;
	/**
	 * Tells the channels bound to `notice.repo` that CI Gate left a PR no thread follows for a person. Resolves
	 * once it is told, or found not to need telling; a rejection makes the GitHub webhook answer 500.
	 */
	notifyStalledPullRequest(notice: StalledPullRequestNotice): Promise<void>;
	/**
	 * Has the open PRs of `repo` checked for conflicts shortly, after a PR was merged into it (see
	 * `tellConflicts`). Resolves once the check is scheduled.
	 */
	watchConflicts(repo: RepoName): Promise<void>;
}

/**
 * That PR `prNumber` of `repo`, which closes no issue with a thread (one opened by hand, for example), was left
 * for a person: CI Gate's comment of run `runId`, or a merge into its base that left it conflicting (`runId`
 * `conflict-<head SHA>`, `runUrl` the PR's page).
 */
export interface StalledPullRequestNotice {
	repo: RepoName;
	prNumber: number;
	stall: PullRequestStall;
	runId: string;
	runUrl: string;
}

/**
 * Where LLM tokens were spent: the agent's own conversation, a workflow run on an issue, a proposer run, a
 * release-demo run, an investigator run, or the Worker's triage of mail and the replies it writes to it.
 */
export type UsageSource =
	| "conversation"
	| RunWorkflow
	| "proposer"
	| "release-demo"
	| "investigator"
	| "mail";

/** The tokens spent on one model, as the Messages API's `usage` counts them. */
export interface ModelTokens {
	/** The model ID as the API reported it. */
	model: string;
	/** Input tokens neither read from nor written to the prompt cache. */
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	/** The searches the `web_search` server tool ran, billed apart from the tokens; none when omitted. */
	webSearchRequests?: number;
}

/** Fields every {@link LlmUsage} carries. */
interface LlmUsageBase extends ModelTokens {
	/** What the call cost in US dollars; `null` when the model's price is not known. */
	costUsd: number | null;
}

/** The tokens of a turn of a thread's conversation. */
export interface ConversationUsage extends LlmUsageBase {
	source: "conversation";
	/** The Chat SDK thread ID. */
	threadId: string;
	/** The channel's repo; `null` when the channel is bound to none. */
	repo: RepoName | null;
	/** The request's parent issue; `null` when there is none yet. */
	issueNumber: number | null;
}

/** The tokens of a planner or issue-worker run on `repo`#`issueNumber`. */
export interface WorkflowUsage extends LlmUsageBase {
	source: RunWorkflow;
	/** The Chat SDK thread ID of the issue; `null` when it is not known. */
	threadId: string | null;
	repo: RepoName;
	issueNumber: number;
	/** GitHub Actions' run ID. */
	runId: string;
	/**
	 * The run's attempt, when known. A usage with one is recorded once per run and attempt, so that the same
	 * attempt read again is not counted twice.
	 */
	runAttempt?: number;
}

/**
 * The tokens of a proposer run on `repo` (proposer.yml, dispatched each weekday morning), which reads the whole repo
 * rather than one issue and belongs to no thread.
 */
export interface ProposerUsage extends LlmUsageBase {
	source: "proposer";
	threadId: null;
	repo: RepoName;
	issueNumber: null;
	/** GitHub Actions' run ID. */
	runId: string;
	runAttempt?: number;
}

/**
 * The tokens of a release-demo run on `repo` (release-demo.yml, started by a release or by the agent), whose agent
 * writes the demo's script from a range of commits and belongs to no thread.
 */
export interface ReleaseDemoUsage extends LlmUsageBase {
	source: "release-demo";
	threadId: null;
	repo: RepoName;
	issueNumber: null;
	/** GitHub Actions' run ID. */
	runId: string;
	runAttempt?: number;
}

/**
 * The tokens of an investigator run on `repo` (investigator.yml, dispatched by `ask_repo`), whose agent answers one
 * thread's question about the repo's code and works on no issue.
 */
export interface InvestigatorUsage extends LlmUsageBase {
	source: "investigator";
	/** The Chat SDK thread ID the question was asked in; `null` when the investigation is not known. */
	threadId: string | null;
	repo: RepoName;
	issueNumber: null;
	/** GitHub Actions' run ID. */
	runId: string;
	runAttempt?: number;
}

/**
 * The tokens of a call the Worker made on a mail message about `repo` (src/mail-replies/): its triage, or the reply
 * written to it. It runs in no workflow and works on no issue.
 */
export interface MailUsage extends LlmUsageBase {
	source: "mail";
	/** The Chat SDK thread ID the message is posted in; `null` before it is posted (e.g. while it is triaged). */
	threadId: string | null;
	repo: RepoName;
	issueNumber: null;
}

/** The tokens of one LLM call or one workflow run, as recorded by {@link UsageLedger}. */
export type LlmUsage =
	| ConversationUsage
	| WorkflowUsage
	| ProposerUsage
	| ReleaseDemoUsage
	| InvestigatorUsage
	| MailUsage;

/**
 * Appends LLM usage to D1's `llm_usage`.
 *
 * Recording is a side matter for its callers, so {@link record} never rejects: a failure is logged and the usage
 * dropped.
 */
export interface UsageLedger {
	/** Appends `usage`; one with a `runAttempt` already recorded for its source and run is skipped. */
	record(usage: LlmUsage): Promise<void>;
}

/**
 * Something that happened to a request, as recorded by {@link RequestEventLog}.
 *
 * - `question_asked`: the planner's questions were posted to the thread.
 * - `reminder_sent`: the requester was reminded of unanswered questions or decisions.
 * - `decision_asked`: a decision card was posted.
 * - `replanned`: the planner was started again on the parent issue.
 * - `retried`: a worker run was started again.
 * - `implemented`: a child issue's pull request was merged.
 * - `completed`: the request's parent issue was closed as completed.
 * - `cancelled`: the request was cancelled.
 */
export type RequestEventKind =
	| "question_asked"
	| "reminder_sent"
	| "decision_asked"
	| "replanned"
	| "retried"
	| "implemented"
	| "completed"
	| "cancelled";

/** A value that survives `JSON.stringify` and `JSON.parse` unchanged. */
export type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

/** One occurrence of a {@link RequestEventKind}. */
export interface RequestEvent {
	/** The Chat SDK thread ID of the request. */
	threadId: string;
	repo: RepoName;
	/** The request's parent issue; `null` before it was created. */
	issueNumber: number | null;
	kind: RequestEventKind;
	/** Counts and targets of the event, such as `{ questions: 3 }` or `{ issue: 12 }`. Omit for none. */
	detail?: { readonly [key: string]: JsonValue };
}

/**
 * Appends request events to D1's `request_events`.
 *
 * Like {@link UsageLedger}, {@link record} never rejects: a failure is logged and the event dropped.
 */
export interface RequestEventLog {
	record(event: RequestEvent): Promise<void>;
}

/** A Claude model ID such as `claude-haiku-5-5`. */
export type ModelId = Anthropic.Messages.Model;

/**
 * A file the user attached to a post of the turn, as the chat platform describes it. Only the description crosses
 * into the thread's Agent; the conversation downloads the bytes from `url` (the platform's `fileDownloader`) for the model
 * to read and for the tools that take files.
 */
export interface ThreadFile {
	name: string;
	/** `null` when the platform gave none. */
	mimeType: string | null;
	/** In bytes; `null` when the platform gave none. */
	size: number | null;
	/**
	 * Where the bytes are: Slack's `url_private` (behind the bot token), Discord's CDN URL of the attachment. Empty
	 * for a Slack file known by `fileId` alone.
	 */
	url: string;
	/** Slack's file ID, for a file the agent uploaded. */
	fileId?: string;
	/** The ID of the post the file is on, by which Discord's expired URL is renewed. */
	messageId?: string;
}

/** What a conversation tool sees of the turn that called it. */
export interface ToolContext {
	env: Env;
	/** The Chat SDK thread ID. */
	threadId: string;
	/** The user whose message the model is answering. */
	user: ChatUser;
	/** The name `user` goes by on the platform; absent when the platform gave none. */
	userName?: string;
	/** The files attached to the turn's posts, in the order the model is shown them (numbered from 1). */
	files: readonly ThreadFile[];
	/** The thread's language, which what a tool shows people (cards, links, reasons) is written in. */
	locale: Locale;
	/** The time zone of {@link user}, which the model's dates and times are in. */
	timeZone: TimeZone;
}

/** A block a tool gives the model as its result, e.g. a PDF it read. */
export type ToolResultBlock =
	| Anthropic.Messages.TextBlockParam
	| Anthropic.Messages.ImageBlockParam
	| Anthropic.Messages.DocumentBlockParam;

/**
 * The output of a tool whose result is content the model reads itself (a PDF, an image) rather than JSON.
 *
 * The conversation gives the model `resultBlocks` as the tool result's content, and its other fields are not
 * shown to the model.
 */
export interface ToolBlocksOutput {
	resultBlocks: ToolResultBlock[];
}

/**
 * A tool the conversation model can call.
 *
 * `model` lets a tool hand the reply that follows its result to another model, e.g. a "why was it done
 * this way?" tool whose explanation needs Sonnet while the conversation runs on Haiku. Register tools in a
 * `ToolRegistry` (src/tools.ts).
 */
export interface ConversationTool<Input = unknown, Output = unknown> {
	/** Must match `^[a-zA-Z0-9_-]{1,64}$`, as the Messages API requires. */
	name: string;
	description: string;
	inputSchema: Anthropic.Messages.Tool.InputSchema;
	/** Makes the API guarantee the input matches `inputSchema` (used by `list_pull_requests`). */
	strict?: boolean;
	/** The model for the reply after this tool's result. Omit to keep the registry's default. */
	model?: ModelId;
	/**
	 * Runs the tool. Its output is given to the model as JSON, or as its blocks when it is a
	 * {@link ToolBlocksOutput}. A thrown error is returned to the model as an error result.
	 */
	run(input: Input, context: ToolContext): Promise<Output>;
	/**
	 * Returns the texts of `output` (a successful run's, without `ephemeral` and `posts`) that the tool took from
	 * outside the model, such as the URLs of a search's results; `web_search`'s `read` may read the URLs in them.
	 *
	 * Omit it when no part of the output is both taken from outside and safe to follow, e.g. when the output
	 * repeats the model's input or holds what the model wrote earlier: the output of a tool without it is never a
	 * source of `web_search`'s `read`.
	 */
	pageSources?(output: Output): string[];
	/**
	 * Marks the calls that only read and give what they read to the model alone: no `reply`, `posts` or
	 * `ephemeral`, and nothing written anywhere. `true` marks every call of the tool; a function is given a call's
	 * input as the model sent it (unchecked) and returns whether that call is one, for a tool whose operations
	 * differ (e.g. `task`, whose `list` reads and whose `add` writes). Such a call repeated in the same turn with the
	 * same input runs again, so that it sees what the calls between them changed (e.g. `task` `list` after `add`).
	 *
	 * Omit it, or return `false`, for any other call: its repeat gets the turn's first result without running, so
	 * that it does not file, post or write twice. A thrown error counts as `false`.
	 */
	readOnly?: true | ReadOnlyCheck<Input>;
}

/**
 * Tells whether a call of a {@link ConversationTool} with `input` only reads (see `ConversationTool.readOnly`).
 *
 * Declared as a method so that a tool with a narrower `Input` can still be registered as a `ConversationTool`,
 * as `run` can.
 */
export type ReadOnlyCheck<Input> = {
	check(input: Input): boolean;
}["check"];
