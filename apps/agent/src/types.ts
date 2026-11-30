import type Anthropic from "@anthropic-ai/sdk";
import type { PlannerResult } from "./planner/types";

/**
 * The Worker's environment: the bindings from wrangler.jsonc (generated into `CloudflareBindings` by
 * `make cf-typegen`) plus the secrets, which wrangler cannot see. Locally the secrets come from
 * apps/agent/.env (see .env.example); in production from `wrangler secret put`.
 */
export interface Env extends CloudflareBindings {
	/** Bot token (`xoxb-…`) of the Slack app. */
	SLACK_BOT_TOKEN: string;
	/** Signing secret of the Slack app, used to verify Events API and Interactivity requests. */
	SLACK_SIGNING_SECRET: string;
	ANTHROPIC_API_KEY: string;
	/** ID of the `omni-stove-agent` GitHub App. Labels only start the planner and issue-worker if this App sets them. */
	AGENT_GH_APP_ID: string;
	/** PEM private key of the `omni-stove-agent` GitHub App. */
	AGENT_GH_APP_PRIVATE_KEY: string;
	/** Bearer token the planner sends to `GET /api/planner/references` and the download URLs it returns. */
	AGENT_API_TOKEN: string;
	/** HMAC-SHA256 key of the planner webhook's `X-Planner-Signature`. */
	AGENT_WEBHOOK_SECRET: string;
	/**
	 * The users registered before anyone can register others, as comma-separated `platform:userId=githubLogin`
	 * (`slack:U012AB3CD=octocat,slack:U045EF6GH=hubot`). They are stored only while no user is registered.
	 */
	INITIAL_USERS: string;
}

/** A chat platform the agent talks on. Matches the Chat SDK adapter name and the thread ID prefix. */
export type Platform = "slack";

/** A user on a chat platform. User IDs are only unique within their platform, so both are always kept. */
export interface ChatUser {
	platform: Platform;
	userId: string;
}

/** A GitHub repository as `owner/name`. */
export type RepoName = `${string}/${string}`;

/** An issue in a repository, as returned after creating it. */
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
	/** Removes a label from an issue. Removing a label that is not on it is not an error. */
	removeLabel(input: {
		repo: RepoName;
		issue: number;
		label: string;
	}): Promise<void>;
	/**
	 * Commits `files` (full contents, paths from the repo root) on a new branch cut from `base`, opens a pull
	 * request from it and returns the pull request.
	 */
	openPullRequest(input: {
		repo: RepoName;
		base: string;
		branch: string;
		commitMessage: string;
		title: string;
		body: string;
		files: readonly { path: string; content: string }[];
	}): Promise<{ number: number; url: string }>;
	/** Returns the UTF-8 contents of the file at `path` (from the repo root) on `ref` (a branch name). */
	readFile(input: {
		repo: RepoName;
		path: string;
		ref: string;
	}): Promise<string>;
}

/** A user seeded from the `INITIAL_USERS` secret. */
export interface InitialUser {
	platform: Platform;
	userId: string;
	githubLogin: string;
}

/** A registered user: only they may make requests and answer questions. */
export interface RegisteredUser extends ChatUser {
	githubLogin: string;
	/** Who registered them; `null` for users seeded from `INITIAL_USERS`. */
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
	 * Registers `user` with `githubLogin`, or changes the login of an already registered user (keeping who
	 * registered them and when), and returns the stored record.
	 *
	 * @throws If `registeredBy` is not registered at the time of the write.
	 */
	register(input: {
		user: ChatUser;
		githubLogin: string;
		registeredBy: ChatUser;
	}): Promise<RegisteredUser>;
	/** Removes the user's registration. Returns `false` if they were not registered. */
	unregister(user: ChatUser): Promise<boolean>;
}

/**
 * One entry of apps/agent/config/channels.json: requests in this channel go to this repo.
 *
 * The fields are plain strings because the file is JSON; the channel resolver validates them.
 */
export interface ChannelBinding {
	/** A {@link Platform}. */
	platform: string;
	/** The platform's channel ID (Slack: `C…`). */
	channelId: string;
	/** A {@link RepoName}. */
	repo: string;
}

/** The shape of apps/agent/config/channels.json. */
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

/** A Claude model ID such as `claude-haiku-5-5`. */
export type ModelId = Anthropic.Messages.Model;

/** What a conversation tool sees of the turn that called it. */
export interface ToolContext {
	env: Env;
	/** The Chat SDK thread ID. */
	threadId: string;
	/** The user whose message the model is answering. */
	user: ChatUser;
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
	/** Makes the API guarantee the input matches `inputSchema` (used by `answer_question`). */
	strict?: boolean;
	/** The model for the reply after this tool's result. Omit to keep the registry's default. */
	model?: ModelId;
	/** Runs the tool. A thrown error is returned to the model as an error result. */
	run(input: Input, context: ToolContext): Promise<Output>;
}
