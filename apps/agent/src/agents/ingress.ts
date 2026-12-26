import { Agent } from "agents";
import { createChatSdkState } from "agents/chat-sdk";
import { type CardElement, Chat } from "chat";
import { APPROVAL_DECISION_MODAL } from "../approvals/modal";
import type { ApprovalPatrolReport } from "../approvals/patrol";
import {
	type ApprovalService,
	approvalServiceFor,
	approvalsTurnedOff,
	sweepApprovals,
} from "../approvals/service";
import type { BookingActionPayload } from "../bookings/card";
import type { BookingOutcome } from "../bookings/desk";
import type { CalendarChangeActionPayload } from "../calendar-changes/card";
import type { CalendarChangeOutcome } from "../calendar-changes/desk";
import { channelLocale } from "../channels/locale";
import { type ChatChannel, ConfigChannelResolver } from "../channels/resolver";
import { channelBindingsFor } from "../channels/store";
import {
	type ChannelPost,
	ChatIngress,
	type ChatThread,
	type PreviewLoginModals,
	type ThreadHandle,
} from "../chat/ingress";
import {
	chatPlatform,
	configuredPlatforms,
	platformOfThread,
} from "../chat/platforms";
import type { PlatformAdapter } from "../chat/platforms/types";
import { REACTION_CLAIM_TTL_MS, slackReactedPosts } from "../chat/reactions";
import type { ChecklistPatrolReport } from "../checklists/patrol";
import {
	type ChecklistService,
	checklistLinked,
	checklistServiceFor,
	receiveSlackJoin,
	slackJoinDepsFor,
	sweepChecklists,
} from "../checklists/service";
import {
	anthropicMessages,
	type ConversationTurn,
} from "../conversation/conversation";
import type { DecisionActionPayload } from "../decisions/card";
import type { DecisionOutcome } from "../decisions/desk";
import { gitHubClientFor } from "../github/client";
import { DEFAULT_LOCALE, type Locale, type LocaleSource } from "../i18n/locale";
import {
	IMAGE_DETAILS_MODAL,
	IMAGE_TEMPLATE_DELETE_MODAL,
	IMAGE_TEMPLATE_LIST_MODAL,
	IMAGE_TEMPLATE_MODAL,
} from "../images/card";
import type {
	ImageDetails,
	ImageDraft,
	ImageForm,
	ImageRequestOutcome,
	ImageRequestRecord,
} from "../images/store";
import { imageTemplatesFor } from "../images/templates";
import { outsideConfidentialChannel } from "../mail-replies/channels";
import { mailReplyStoreFor } from "../mail-replies/store";
import type { MeetingPrepPress } from "../meeting-prep/actions";
import type { MeetingPrepActionPayload } from "../meeting-prep/card";
import type { MeetingActionPayload } from "../meetings/card";
import type { MeetingOutcome } from "../meetings/desk";
import { D1IssueThreadLookup, D1ManualIssueWatch } from "../notify/issue-links";
import { D1RunLedger } from "../notify/runs";
import type { PlannerWebhook } from "../planner/types";
import { PREVIEW_LOGIN_MODAL } from "../preview/login-card";
import { openLogin, submitLogin } from "../preview/login-desk";
import { previewLoginsFor } from "../preview/logins";
import type { HandoverActionPayload } from "../progress/card";
import type { HandoverOutcome } from "../progress/desk";
import { proposalStoreFor } from "../proposals/store";
import { tellConflicts } from "../pulls/conflicts";
import {
	type DigestReport,
	type MergeWindow,
	postMergedPullRequests,
	postOpenPullRequests,
} from "../pulls/digest";
import { refixPullRequest } from "../pulls/refix";
import { D1StallNoticeLog } from "../pulls/stall-notices";
import { notifyStalledPullRequest } from "../pulls/stalled";
import type { QuestionActionPayload } from "../questions/card";
import type { AnswerOutcome } from "../questions/desk";
import { relayStoreFor } from "../relays/store";
import { releaseDemoStoreFor } from "../release-demos/store";
import { RECONCILE_INTERVAL_SECONDS, reconcile } from "../runs/reconcile";
import { CONFIG_MODAL, type ConfigDeps } from "../settings/modal";
import { disabledGroupsFor, settingsStoreFor } from "../settings/store";
import { userSettingsFor } from "../settings/user-settings";
import { type AgentStatus, agentStatus } from "../status";
import { SURVEY_ANSWER_MODAL } from "../surveys/modal";
import type { SurveyPatrolReport } from "../surveys/patrol";
import {
	surveyServiceFor,
	surveysTurnedOff,
	sweepSurveys,
} from "../surveys/service";
import type { SurveyPost } from "../surveys/types";
import { type ApiTurnJob, executeApiTurn } from "../turn-api/route";
import { apiTurnsFor } from "../turn-api/store";
import type {
	ChatUser,
	Env,
	IssueThreadLink,
	Platform,
	RepoName,
	StalledPullRequestNotice,
	ThreadGitHubEvent,
	ThreadPost,
	UnattendedRunInput,
	WorkflowResultEnvelope,
} from "../types";
import { adminRosterFor, anyAdmin, rootAdminCheckFor } from "../users/admins";
import { membershipFor } from "../users/membership";
import { userRegistryFor } from "../users/registry";
import { ThreadAgent } from "./thread";
import type { ThreadReply } from "./thread-session";

/** How long the Chat SDK waits for a pause in a user's posts before answering them together. */
const BURST_DEBOUNCE_MS = 1500;

/** The name the bot goes by in the Chat SDK. */
const BOT_USER_NAME = "agent";

const ANY_TEXT = /[\s\S]*/;

/** The Worker's route for chat webhooks (see `createApp`), whose last segment names the platform. */
const WEBHOOK_PATH = /^\/webhooks\/([^/]+)$/;

/** The method `scheduleEvery` calls; also how the reconciliation's schedule is found to cancel it. */
const RECONCILE_CALLBACK = "reconcileRuns";

/** The method the API's turns are scheduled to run in ({@link IngressAgent.takeApiTurn}). */
const API_TURN_CALLBACK = "runApiTurn";

/** The method Slack's join callbacks are scheduled to run in ({@link IngressAgent.receiveSlackJoin}). */
const SLACK_JOIN_CALLBACK = "startSlackJoin";

// GitHub computes a PR's mergeability lazily after its base moves, so reading it right at the merge gives unknown.
const CONFLICT_CHECK_DELAY_SECONDS = 60;
const CONFLICT_CHECK_ATTEMPTS = 3;

/** What {@link IngressAgent.checkConflicts} is scheduled with. */
interface ConflictCheck {
	repo: RepoName;
	/** 1 for the check right after the merge, counting up for each check of PRs still unknown. */
	attempt: number;
}

// The reconciliation, the channel digests and the stalled-PR notice only log what GitHub refused; nobody reads
// those reasons in a thread, so they have no reader's language to follow.
const LOGGED_REASONS_LOCALE: LocaleSource = () => DEFAULT_LOCALE;

/**
 * Builds the Chat SDK `Chat` with the adapter of each platform whose secrets are all set, its state in
 * `ChatSdkStateAgent` sub-agents, and the handlers that route events to `ingress`.
 *
 * Call it inside a request or RPC call of the ingress Agent, where `createChatSdkState()` finds the Agent.
 *
 * @returns The `Chat`, and the registered adapters by platform, which post outside of a webhook.
 */
function createBot(env: Env, ingress: ChatIngress) {
	const adapters = new Map<Platform, PlatformAdapter>(
		configuredPlatforms(env).map((platform) => [
			platform.name,
			platform.createAdapter(env),
		]),
	);
	const chat = new Chat({
		userName: BOT_USER_NAME,
		adapters: Object.fromEntries(adapters),
		state: createChatSdkState(),
		concurrency: { strategy: "burst", debounceMs: BURST_DEBOUNCE_MS },
	});
	chat.onNewMention((thread, message, context?: unknown) =>
		ingress.mention(thread, message, context),
	);
	chat.onSubscribedMessage((thread, message, context?: unknown) =>
		ingress.message(thread, message, context),
	);
	// The thread of a post `channel_post` delivered is not subscribed, as the agent is not to answer every post
	// there; its first reply reaches the ingress only through a pattern that takes every other post.
	chat.onNewMessage(ANY_TEXT, (thread, message) =>
		ingress.otherMessage(thread, message),
	);
	// Without an emoji filter: the SDK filters by its own emoji names, and the ingress matches Slack's name instead.
	chat.onReaction((event) => ingress.reaction(event));
	chat.onSlashCommand((event) => ingress.command(event));
	chat.onAction(async (event) => {
		// The SDK has no thread for a press in a modal, nor for one in a surface without threads.
		const { thread } = event;
		if (thread === null) {
			await ingress.modalAction(event);
			return;
		}
		await ingress.action({ ...event, thread });
	});
	chat.onModalSubmit(IMAGE_DETAILS_MODAL, (event) =>
		ingress.submitImageDetails(event),
	);
	chat.onModalSubmit(IMAGE_TEMPLATE_MODAL, (event) =>
		ingress.submitImageTemplate(event),
	);
	chat.onModalSubmit(IMAGE_TEMPLATE_LIST_MODAL, (event) =>
		ingress.submitImageTemplateList(event),
	);
	chat.onModalSubmit(IMAGE_TEMPLATE_DELETE_MODAL, (event) =>
		ingress.submitImageTemplateDelete(event),
	);
	chat.onModalSubmit(PREVIEW_LOGIN_MODAL, (event) =>
		ingress.submitPreviewLogin(event),
	);
	chat.onModalSubmit(CONFIG_MODAL, (event) => ingress.submitConfig(event));
	chat.onModalSubmit(SURVEY_ANSWER_MODAL, (event) =>
		ingress.submitSurveyAnswer(event),
	);
	chat.onModalSubmit(APPROVAL_DECISION_MODAL, (event) =>
		ingress.submitApprovalDecision(event),
	);
	return { chat, adapters };
}

type Bot = ReturnType<typeof createBot>;

/**
 * The single Agent (instance name `default`, binding `INGRESS`) that receives chat webhooks, planner and workflow
 * results and the GitHub App's events, and reconciles runs with GitHub.
 *
 * It owns the Chat SDK `Chat` with the adapters of the platforms that are set up; the SDK keeps its subscriptions, locks and deduplication in
 * `ChatSdkStateAgent` sub-agents (`createChatSdkState()`). Each thread's state lives in a `ThreadAgent` sub-agent
 * named by the thread ID. What is done with events is in {@link ChatIngress}; posts and button presses by people
 * `membershipFor` refuses (not in the Slack workspace or a guest, not in the Discord guild or without an allowed
 * role) are ignored there.
 *
 * Reached from the Worker entry: `fetch` with a chat webhook request already verified there, `receivePlannerResult`,
 * `receiveResult` and `receiveGitHubEvent` from the webhooks, `watchRuns` when a webhook leaves a run active,
 * `notifyStalledPullRequest` and `watchConflicts` from the GitHub webhook, `postToChannel`, `runUnattended` and
 * `takeApiTurn` from `POST /api/turns`, `status` for `GET /`, `postOpenPullRequests` and `postMergedPullRequests` from the Cron Triggers; and from a `ThreadAgent`, `postToThread` for
 * its reminders and notices, `publishToThread` for the cards its notices redraw, and `postToChannel` for its notices
 * to the channel, `postInThread`, `postSurveyCard` and `editInThread` for the cards of its questions and checklists,
 * and `checkChecklistLink` once a GitHub login is registered; `postCardToChannel` from the
 * proposals webhook and the release demos webhook, `deleteFromChannel` from the proposals webhook, `receiveSlackJoin`
 * from the Slack webhook, `checkChecklistLink` from the Google linking route, and `patrolSurveys`,
 * `patrolChecklists` and `patrolApprovals` from the Cron Trigger. The buttons of the questions', the checklists' and
 * the approvals' cards, the questions' answer modal and the approvals' decision modal are handled here, outside of any
 * thread's Agent; a `ThreadAgent` posts and rewrites its approvals' cards through `postInThread` and `editInThread`.
 *
 * While D1's `runs` has active runs, {@link reconcileRuns} runs every {@link RECONCILE_INTERVAL_SECONDS} seconds;
 * it stops itself once none is left.
 */
export class IngressAgent extends Agent<Env> {
	#bot: Bot | undefined;
	#ingress: ChatIngress | undefined;
	// Taken from the chat platforms' requests rather than configured, like the OAuth callback's redirect URI. Every
	// turn is answered while handling the request that brought it, so it is known by then.
	#origin: string | null = null;

	/**
	 * Starts the reconciliation if runs are active, so that a run whose webhook failed to start it (see
	 * `watchedLedger`) is reconciled once the Agent wakes again.
	 */
	async onStart(): Promise<void> {
		try {
			if ((await new D1RunLedger(this.env.DB).activeCount()) > 0) {
				await this.watchRuns();
			}
		} catch (error) {
			console.error("checking for active runs on start failed", error);
		}
	}

	/**
	 * Passes a chat platform's webhook request, already verified by the Worker's routes, to the Chat SDK adapter of
	 * the platform its path names (`/webhooks/<platform>`). The SDK answers at once and runs the handlers in the
	 * background, as the platforms expect an answer within seconds (Slack: 3). The request's origin is the Worker's
	 * public origin, given to the turns for the Google linking link.
	 *
	 * @returns The SDK's answer, or 404 when the path names no platform whose adapter is registered.
	 */
	async onRequest(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const name = WEBHOOK_PATH.exec(url.pathname)?.[1];
		const platform = name === undefined ? null : chatPlatform(name);
		const { chat, adapters } = this.#chatBot();
		if (platform === null || !adapters.has(platform.name)) {
			return Response.json(
				{ error: "no chat platform is set up at this path" },
				{ status: 404 },
			);
		}
		this.#origin = url.origin;
		return chat.webhooks[platform.name](request, {
			waitUntil: (task: Promise<unknown>) => this.ctx.waitUntil(task),
		});
	}

	/** Hands a planner result to the thread `threadId` and posts what comes of it there. */
	async receivePlannerResult(
		threadId: string,
		webhook: PlannerWebhook,
	): Promise<void> {
		await this.#chatIngress().deliverPlannerResult(threadId, webhook);
	}

	/** Hands a workflow's result about `issue` to its thread and posts what comes of it there. */
	async receiveResult(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): Promise<void> {
		await this.#chatIngress().deliverResult(issue, envelope);
	}

	/** Hands a GitHub App event about `issue` to its thread and posts what comes of it there. */
	async receiveGitHubEvent(
		issue: IssueThreadLink,
		event: ThreadGitHubEvent,
	): Promise<void> {
		await this.#chatIngress().deliverGitHubEvent(issue, event);
	}

	/**
	 * Tells the channels bound to the repo that CI Gate left a PR no thread follows for a person (see
	 * {@link notifyStalledPullRequest}). The GitHub webhook calls it.
	 *
	 * @throws If the PR cannot be read, or no bound channel could be posted to.
	 */
	async notifyStalledPullRequest(
		notice: StalledPullRequestNotice,
	): Promise<void> {
		const ingress = this.#chatIngress();
		const outcome = await notifyStalledPullRequest(
			{
				github: gitHubClientFor(this.env, LOGGED_REASONS_LOCALE),
				users: userRegistryFor(this.env),
				channels: (await channelBindingsFor(this.env).load()).channels,
				post: (channel, card) => ingress.postToChannel(channel, card),
			},
			notice,
		);
		console.log(
			`stalled PR ${notice.repo}#${notice.prNumber} (run ${notice.runId}): ${JSON.stringify(outcome)}`,
		);
	}

	/**
	 * Schedules {@link checkConflicts} for `repo` in {@link CONFLICT_CHECK_DELAY_SECONDS} seconds. The GitHub
	 * webhook calls it when a PR is merged into `repo`; merges before the check runs share it.
	 */
	async watchConflicts(repo: RepoName): Promise<void> {
		await this.schedule<ConflictCheck>(
			CONFLICT_CHECK_DELAY_SECONDS,
			"checkConflicts",
			{ repo, attempt: 1 },
			{ idempotent: true },
		);
	}

	/**
	 * The scheduled callback of {@link watchConflicts}: tells of the open PRs of the repo that newly conflict (see
	 * {@link tellConflicts}), to their threads or to the bound channels, and checks again later, up to
	 * {@link CONFLICT_CHECK_ATTEMPTS} times in all, while GitHub is still computing whether some PR conflicts.
	 *
	 * @throws If the open PRs cannot be listed.
	 */
	async checkConflicts(check: ConflictCheck): Promise<void> {
		const ingress = this.#chatIngress();
		const report = await tellConflicts(
			{
				github: gitHubClientFor(this.env, LOGGED_REASONS_LOCALE),
				lookup: new D1IssueThreadLookup(this.env.DB),
				notices: new D1StallNoticeLog(this.env.DB),
				deliver: (issue, event) => ingress.deliverGitHubEvent(issue, event),
				notify: (notice) => this.notifyStalledPullRequest(notice),
			},
			check.repo,
		);
		console.log(
			`conflicts of ${check.repo} (check ${check.attempt}): ${JSON.stringify(report)}`,
		);
		if (
			(report.pending > 0 || report.failures > 0) &&
			check.attempt < CONFLICT_CHECK_ATTEMPTS
		) {
			await this.schedule<ConflictCheck>(
				CONFLICT_CHECK_DELAY_SECONDS * (check.attempt + 1),
				"checkConflicts",
				{ repo: check.repo, attempt: check.attempt + 1 },
				{ idempotent: true },
			);
		}
	}

	/** Posts Markdown to the thread `threadId`; a `ThreadAgent` sends its reminders through this. */
	async postToThread(threadId: string, markdown: string): Promise<void> {
		await this.#chatIngress().post(threadId, markdown);
	}

	/**
	 * Posts `posts` to the thread `threadId` as a turn's posts are, redrawing a booking's card it already has; a
	 * `ThreadAgent` sends what its notices found through this.
	 */
	async publishToThread(threadId: string, posts: ThreadPost[]): Promise<void> {
		await this.#chatIngress().publish(threadId, posts);
	}

	/**
	 * Posts Markdown at the top level of `channel`, outside of any thread; a `ThreadAgent` sends the notices meant
	 * for its bound channel, and what `channel_post` delivers, through this.
	 *
	 * @returns The thread ID of the replies to the post.
	 * @throws See `ChatIngress.postToChannel`.
	 */
	async postToChannel(channel: ChatChannel, markdown: string): Promise<string> {
		return this.#chatIngress().postToChannel(channel, { markdown });
	}

	/**
	 * Posts `card` at the top level of `channel`, outside of any thread; the proposals webhook posts each proposal's
	 * card through this.
	 *
	 * @returns The thread ID of the replies to the card, and the card's message ID for {@link deleteFromChannel}.
	 * @throws See `ChatIngress.postToChannel`.
	 */
	async postCardToChannel(
		channel: ChatChannel,
		card: CardElement,
	): Promise<ChannelPost> {
		return this.#chatIngress().postCardToChannel(channel, card);
	}

	/**
	 * Deletes the post `messageId` that {@link postCardToChannel} made in `channel`; the proposals webhook takes back
	 * the card of a proposal it could not record through this.
	 *
	 * @throws See `ChatIngress.deleteFromChannel`.
	 */
	async deleteFromChannel(
		channel: ChatChannel,
		messageId: string,
	): Promise<void> {
		await this.#chatIngress().deleteFromChannel(channel, messageId);
	}

	/**
	 * Runs a prompt no one watches in the thread `input.threadId` (`ThreadSession.runUnattended`), through its
	 * `ThreadAgent`.
	 *
	 * @returns The text to post, or `null` when there is nothing to tell.
	 * @throws What the run throws.
	 */
	async runUnattended(input: UnattendedRunInput): Promise<string | null> {
		const thread = await this.subAgent(ThreadAgent, input.threadId);
		return (await thread.runUnattended(input)) as string | null;
	}

	/**
	 * Takes a turn `POST /api/turns` posted (its `TurnApiDeps.defer`), scheduling {@link runApiTurn} with it at once
	 * and returning: the schedule runs it to the end however long it takes, where the request's `waitUntil` would be
	 * cut 30 seconds after the response.
	 */
	async takeApiTurn(job: ApiTurnJob): Promise<void> {
		await this.schedule<ApiTurnJob>(0, API_TURN_CALLBACK, job);
	}

	/**
	 * The scheduled callback of {@link takeApiTurn}: runs the turn as its token's issuer in the thread of its post and
	 * replies there (`executeApiTurn`, which logs rather than throws what fails).
	 */
	async runApiTurn(job: ApiTurnJob): Promise<void> {
		const ingress = this.#chatIngress();
		await executeApiTurn(
			{
				run: (input) => this.runUnattended(input),
				poster: {
					postToChannel: (channel, markdown) =>
						ingress.postToChannel(channel, { markdown }),
					postToThread: (threadId, markdown) =>
						ingress.post(threadId, markdown),
				},
				turns: apiTurnsFor(this.env),
			},
			job,
		);
	}

	/**
	 * Posts `card` in the thread `threadId`; the release demos webhook posts a remade draft's card in its
	 * predecessor's thread through this.
	 *
	 * @throws If the chat platform fails.
	 */
	async postCardToThread(threadId: string, card: CardElement): Promise<void> {
		await this.#chatIngress().postCard(threadId, card);
	}

	/**
	 * Posts `message` in the thread `threadId` and returns its message ID; a `ThreadAgent` posts the cards of its
	 * questions (`survey`) through this.
	 *
	 * @throws If the chat platform fails.
	 */
	async postInThread(
		threadId: string,
		message: CardElement | { markdown: string },
	): Promise<string> {
		return this.#chatIngress().postInThread(threadId, message);
	}

	/**
	 * Posts `card` at the top level of the Slack channel `channelId`; a `ThreadAgent` posts the question card of a
	 * question it sends through this.
	 *
	 * @returns The post and the thread under it.
	 * @throws See `ChatIngress.postToChannel`.
	 */
	async postSurveyCard(
		channelId: string,
		card: CardElement,
	): Promise<SurveyPost> {
		return this.#chatIngress().surveyChat().postInChannel(channelId, card);
	}

	/**
	 * Rewrites the post `messageId` of the thread `threadId` as `card`; a `ThreadAgent` rewrites the cards of its
	 * questions through this.
	 *
	 * @throws If the chat platform fails.
	 */
	async editInThread(
		threadId: string,
		messageId: string,
		card: CardElement,
	): Promise<void> {
		await this.#chatIngress().editInThread(threadId, messageId, card);
	}

	/**
	 * Moves on the questions whose time came (`sweepSurveys`): finishes those left midway, closes those past their
	 * deadline or answered by everyone, and sends the reminders due where questions are not turned off. The Worker's
	 * Cron Trigger calls it every 5 minutes.
	 *
	 * @returns What the sweep did.
	 */
	async patrolSurveys(): Promise<SurveyPatrolReport> {
		const report = await sweepSurveys(
			surveyServiceFor(this.env, this.#chatIngress().surveyChat()),
			settingsStoreFor(this.env),
		);
		console.log(`surveys: ${JSON.stringify(report)}`);
		return report;
	}

	/**
	 * Takes a `team_join` or `member_joined_channel` callback the Slack webhook read from its body
	 * (`slackJoinCallback`), scheduling {@link startSlackJoin} with it at once and returning, so that the webhook answers
	 * within Slack's 3 seconds and a failure to take it is answered with an error Slack retries.
	 */
	async receiveSlackJoin(payload: Record<string, unknown>): Promise<void> {
		await this.schedule<Record<string, unknown>>(
			0,
			SLACK_JOIN_CALLBACK,
			payload,
		);
	}

	/**
	 * The scheduled callback of {@link receiveSlackJoin}: starts the checklists the join triggers and completes the steps
	 * waiting for it (`receiveSlackJoin` of src/checklists/service.ts). The same callback taken twice starts each
	 * checklist once. What fails is logged, as nothing awaits it.
	 */
	async startSlackJoin(payload: Record<string, unknown>): Promise<void> {
		try {
			const report = await receiveSlackJoin(
				this.#checklistService(),
				payload,
				slackJoinDepsFor(this.env),
			);
			console.log(`checklists: a Slack join: ${JSON.stringify(report)}`);
		} catch (error) {
			console.error("checklists: could not take a Slack join", error);
		}
	}

	/**
	 * Completes, without waiting for the sweep, the steps of `user` that their link of `kind` completes
	 * (`checklistLinked`): the Google linking route calls it once an account is linked, and a `ThreadAgent` once a
	 * GitHub login is registered.
	 *
	 * @throws If D1 cannot be read.
	 */
	async checkChecklistLink(
		user: ChatUser,
		kind: "github" | "google",
	): Promise<void> {
		const report = await checklistLinked(this.#checklistService(), {
			user,
			kind,
		});
		if (report.completed > 0 || report.failed > 0) {
			console.log(
				`checklists: ${user.userId} linked ${kind}: ${JSON.stringify(report)}`,
			);
		}
	}

	/**
	 * Moves the checklists on (`sweepChecklists`): starts the scheduled ones whose time came, completes the steps whose
	 * conditions are met, finishes and tells of those left midway, and reminds of the steps due, where checklists are
	 * not turned off. The Worker's Cron Trigger calls it every 5 minutes.
	 *
	 * @returns What the sweep did.
	 */
	async patrolChecklists(): Promise<ChecklistPatrolReport> {
		const report = await sweepChecklists(this.#checklistService());
		console.log(`checklists: ${JSON.stringify(report)}`);
		return report;
	}

	/**
	 * Moves on the approvals whose time came (`sweepApprovals`): goes on gathering the materials a process stopped
	 * gathering and posts their confirmation cards, ends those whose approver's card a process stopped posting, and posts
	 * the reminders to the approvers and the notices to the requesters that are due, where approvals are not turned off.
	 * The Worker's Cron Trigger calls it every 5 minutes.
	 *
	 * @returns What the sweep did.
	 */
	async patrolApprovals(): Promise<ApprovalPatrolReport> {
		const report = await sweepApprovals(
			this.#approvalService(),
			settingsStoreFor(this.env),
		);
		console.log(`approvals: ${JSON.stringify(report)}`);
		return report;
	}

	/** The approvals of the deployment, posting through this Agent's chat. */
	#approvalService(): ApprovalService {
		return approvalServiceFor(this.env, this.#chatIngress().approvalChat());
	}

	/** The checklists of the deployment, posting through this Agent's chat. */
	#checklistService(): ChecklistService {
		return checklistServiceFor(
			this.env,
			this.#chatIngress().checklistChat(),
			settingsStoreFor(this.env),
		);
	}

	/**
	 * Starts {@link reconcileRuns} every {@link RECONCILE_INTERVAL_SECONDS} seconds. Calling it while the schedule
	 * exists does nothing: `scheduleEvery` keeps one schedule per callback, interval and payload.
	 */
	async watchRuns(): Promise<void> {
		// Started here and cancelled once no run is active, not left running: with no run there is nothing a webhook
		// could have missed.
		await this.scheduleEvery(RECONCILE_INTERVAL_SECONDS, RECONCILE_CALLBACK);
	}

	/**
	 * The reconciliation's scheduled callback: checks the active runs and the manual issues against GitHub (see
	 * `reconcile`), tells each thread what was found, and cancels its own schedule once no run is active.
	 *
	 * A thread that fails to take its notices is logged and the others are still told; what was found is already
	 * recorded, so it is not found again.
	 */
	async reconcileRuns(): Promise<void> {
		const ledger = new D1RunLedger(this.env.DB);
		const report = await reconcile({
			ledger,
			links: new D1IssueThreadLookup(this.env.DB),
			manuals: new D1ManualIssueWatch(this.env.DB),
			github: gitHubClientFor(this.env, LOGGED_REASONS_LOCALE),
		});
		const ingress = this.#chatIngress();
		for (const found of report.threads) {
			try {
				await ingress.deliverReconciled(found);
			} catch (error) {
				console.error(
					`telling ${found.threadId} what the reconciliation found failed`,
					error,
				);
			}
		}
		if (report.failures > 0) {
			console.warn(
				`reconcile: ${report.failures} runs or manual issues could not be checked; they are checked again next time`,
			);
		}
		if (report.idle) {
			await this.#stopReconciling(ledger);
		}
	}

	/**
	 * Posts each bound channel's open pull requests at the top level of the channel (see
	 * {@link postOpenPullRequests}). The Worker's Cron Trigger calls it every weekday morning.
	 *
	 * @returns How many channels were posted to, skipped for having none, and failed.
	 */
	async postOpenPullRequests(): Promise<DigestReport> {
		const ingress = this.#chatIngress();
		const report = await postOpenPullRequests({
			github: gitHubClientFor(this.env, LOGGED_REASONS_LOCALE),
			channels: (await channelBindingsFor(this.env).load()).channels,
			post: (channel, card) => ingress.postToChannel(channel, card),
		});
		console.log(
			`open pull requests: posted to ${report.posted} channels, ${report.empty} had none, ${report.failures} failed`,
		);
		return report;
	}

	/**
	 * Posts to each bound channel the pull requests its repo merged in `window`, at the top level of the channel
	 * (see {@link postMergedPullRequests}). The Worker's Cron Triggers call it every weekday morning and weekly.
	 *
	 * @returns How many channels were posted to, skipped for having none, and failed.
	 */
	async postMergedPullRequests(window: MergeWindow): Promise<DigestReport> {
		const ingress = this.#chatIngress();
		const report = await postMergedPullRequests({
			github: gitHubClientFor(this.env, LOGGED_REASONS_LOCALE),
			messages: anthropicMessages(this.env.ANTHROPIC_API_KEY),
			channels: (await channelBindingsFor(this.env).load()).channels,
			window,
			post: (channel, card) => ingress.postToChannel(channel, card),
		});
		console.log(
			`${window.period} merged pull requests: posted to ${report.posted} channels, ${report.empty} had none, ${report.failures} failed`,
		);
		return report;
	}

	/** Returns whether the agent is ready to take requests. */
	async status(): Promise<AgentStatus> {
		return agentStatus(this.name, this.env);
	}

	// A webhook may record a run between the reconciliation's count and the cancel, and its watchRuns then found the
	// schedule still there; counting again after the cancel puts the schedule back for it.
	async #stopReconciling(ledger: D1RunLedger): Promise<void> {
		for (const schedule of this.getSchedules()) {
			if (schedule.callback === RECONCILE_CALLBACK) {
				await this.cancelSchedule(schedule.id);
			}
		}
		if ((await ledger.activeCount()) > 0) {
			await this.watchRuns();
		}
	}

	#configDeps(): ConfigDeps {
		const root = rootAdminCheckFor(this.env);
		return {
			users: userRegistryFor(this.env),
			admins: anyAdmin(root, adminRosterFor(this.env)),
			root,
			settings: settingsStoreFor(this.env),
			userSettings: userSettingsFor(this.env),
		};
	}

	#chatBot(): Bot {
		this.#bot ??= createBot(this.env, this.#chatIngress());
		return this.#bot;
	}

	#chatIngress(): ChatIngress {
		this.#ingress ??= new ChatIngress({
			threads: (threadId) => this.#thread(threadId),
			poster: async (platform) => {
				const { chat, adapters } = this.#chatBot();
				const adapter = adapters.get(platform);
				if (adapter === undefined) {
					throw new Error(
						`${platform} is not set up (its secrets are not all set); cannot post there`,
					);
				}
				// Webhooks set the adapter up on their own, but results, events and reminders are posted outside of one.
				await chat.initialize();
				return adapter;
			},
			origin: () => this.#origin,
			snapshots: this.env.SNAPSHOTS,
			env: this.env,
			membership: outsideConfidentialChannel(
				membershipFor(this.env),
				mailReplyStoreFor(this.env),
			),
			background: (task) => this.ctx.waitUntil(task),
			refix: async (input, locale) =>
				refixPullRequest(
					{
						github: gitHubClientFor(this.env, () => locale),
						users: userRegistryFor(this.env),
						channels: new ConfigChannelResolver(
							await channelBindingsFor(this.env).load(),
						),
					},
					input,
					locale,
				),
			channelLocale: async (channel) =>
				channelLocale(channel, await channelBindingsFor(this.env).load()),
			previewLogins: this.#previewLoginModals(),
			imageTemplates: async (channel) => {
				const settings = settingsStoreFor(this.env);
				const off = disabledGroupsFor(
					...(await Promise.all([
						settings.disabledTools(),
						settings.channelDisabledTools(channel),
					])),
					channel.platform,
				);
				return off.has("images") ? null : imageTemplatesFor(this.env, channel);
			},
			proposals: (locale) => ({
				store: proposalStoreFor(this.env),
				github: gitHubClientFor(this.env, () => locale),
				users: userRegistryFor(this.env),
			}),
			releaseDemos: (locale) => ({
				store: releaseDemoStoreFor(this.env),
				github: gitHubClientFor(this.env, () => locale),
				users: userRegistryFor(this.env),
			}),
			config: this.#configDeps(),
			relays: relayStoreFor(this.env),
			surveys: () => {
				const service = surveyServiceFor(
					this.env,
					this.#chatIngress().surveyChat(),
				);
				const settings = settingsStoreFor(this.env);
				return {
					desk: service.desk,
					store: service.store,
					names: service.directory,
					turnedOff: (survey) => surveysTurnedOff(settings, survey),
				};
			},
			checklists: () => {
				const service = this.#checklistService();
				return {
					...service.deps,
					drafts: service.drafts,
					admins: service.admins,
					names: service.names,
				};
			},
			approvals: () => {
				const service = this.#approvalService();
				const settings = settingsStoreFor(this.env);
				return {
					desk: service.desk,
					store: service.store,
					turnedOff: (approval) => approvalsTurnedOff(settings, approval),
				};
			},
			reactedPosts: slackReactedPosts(this.env),
			openThread: (threadId) => this.#openThread(threadId),
			reactionClaims: {
				claim: async (key) =>
					(await this.#chatState()).setIfNotExists(
						key,
						true,
						REACTION_CLAIM_TTL_MS,
					),
				release: async (key) => (await this.#chatState()).delete(key),
			},
		});
		return this.#ingress;
	}

	/** The Chat SDK's state, where it keeps subscriptions; connected before it is returned. */
	async #chatState() {
		const { chat } = this.#chatBot();
		await chat.initialize();
		return chat.getState();
	}

	/**
	 * Returns the thread `threadId` as `ChatIngress` answers in it, for a thread no chat event handed over: posts go
	 * through its platform's adapter and the subscription into the Chat SDK's state, as the SDK's own thread does.
	 *
	 * @throws If the thread is not on a platform that is set up.
	 */
	async #openThread(threadId: string): Promise<ChatThread> {
		const platform = platformOfThread(threadId);
		const adapter =
			platform === null
				? undefined
				: this.#chatBot().adapters.get(platform.name);
		if (adapter === undefined) {
			throw new Error(
				`thread ${threadId} is not on a platform that is set up; cannot answer there`,
			);
		}
		const state = await this.#chatState();
		return {
			id: threadId,
			post: (message) => adapter.postMessage(threadId, message),
			postEphemeral: async (user, message) =>
				adapter.postEphemeral === undefined
					? null
					: adapter.postEphemeral(threadId, user, message),
			subscribe: () => state.subscribe(threadId),
			unsubscribe: () => state.unsubscribe(threadId),
			adapter: {
				addReaction: (to, messageId, emoji) =>
					adapter.addReaction(to, messageId, emoji),
				removeReaction: (to, messageId, emoji) =>
					adapter.removeReaction(to, messageId, emoji),
			},
		};
	}

	#previewLoginModals(): PreviewLoginModals {
		const deps = () => ({
			users: userRegistryFor(this.env),
			admins: anyAdmin(rootAdminCheckFor(this.env), adminRosterFor(this.env)),
			store: previewLoginsFor(this.env),
		});
		return {
			open: (draftId, user, locale) =>
				openLogin(deps(), { actor: user, draftId }, locale),
			submit: (draftId, user, values, locale) =>
				submitLogin(deps(), { actor: user, draftId, values }, locale),
		};
	}

	async #thread(threadId: string): Promise<ThreadHandle> {
		const thread = await this.subAgent(ThreadAgent, threadId);
		// The stub's methods are typed through RPC serialization; the values are the plain data they return.
		return {
			locale: () => thread.locale() as Promise<Locale>,
			converse: (turn: ConversationTurn) =>
				thread.converse(turn) as Promise<ThreadReply>,
			rememberCard: (requestId: number, messageId: string) =>
				thread.rememberCard(requestId, messageId) as Promise<void>,
			rememberDecisionCard: (decisionId: number, messageId: string) =>
				thread.rememberDecisionCard(decisionId, messageId) as Promise<void>,
			rememberHandoverCard: (handoverId: number, messageId: string) =>
				thread.rememberHandoverCard(handoverId, messageId) as Promise<void>,
			rememberBookingCard: (bookingId: string, messageId: string) =>
				thread.rememberBookingCard(bookingId, messageId) as Promise<void>,
			rememberMeetingCard: (proposalId: number, messageId: string) =>
				thread.rememberMeetingCard(proposalId, messageId) as Promise<void>,
			rememberCalendarChangeCard: (changeId: number, messageId: string) =>
				thread.rememberCalendarChangeCard(changeId, messageId) as Promise<void>,
			rememberImageCard: (requestId: number, messageId: string) =>
				thread.rememberImageCard(requestId, messageId) as Promise<void>,
			rememberImages: (files, drawn) =>
				thread.rememberImages(files, drawn) as Promise<void>,
			imageRequest: (requestId: number) =>
				thread.imageRequest(requestId) as Promise<ImageForm | null>,
			completeImageRequest: (
				requestId: number,
				details: ImageDetails,
				user: ChatUser,
			) =>
				thread.completeImageRequest(
					requestId,
					details,
					user,
				) as Promise<ImageRequestOutcome>,
			writeImageDraft: (requestId: number, draftId: number) =>
				thread.writeImageDraft(
					requestId,
					draftId,
				) as Promise<ImageDraft | null>,
			retryImageRequest: (requestId: number, user: ChatUser) =>
				thread.retryImageRequest(
					requestId,
					user,
				) as Promise<ImageRequestOutcome>,
			closeImageRedraws: () =>
				thread.closeImageRedraws() as Promise<ImageRequestRecord[]>,
			drawImageRequest: (requestId: number) =>
				thread.drawImageRequest(requestId) as Promise<{
					request: ImageRequestRecord | null;
					posts: ThreadPost[];
				}>,
			pressQuestionButton: (payload: QuestionActionPayload, user: ChatUser) =>
				thread.pressQuestionButton(payload, user) as Promise<AnswerOutcome>,
			pressDecisionButton: (payload: DecisionActionPayload, user: ChatUser) =>
				thread.pressDecisionButton(payload, user) as Promise<DecisionOutcome>,
			pressHandoverButton: (payload: HandoverActionPayload, user: ChatUser) =>
				thread.pressHandoverButton(payload, user) as Promise<HandoverOutcome>,
			pressBookingButton: (
				payload: BookingActionPayload,
				user: ChatUser,
				origin: string | null,
			) =>
				thread.pressBookingButton(
					payload,
					user,
					origin,
				) as Promise<BookingOutcome>,
			pressMeetingButton: (payload: MeetingActionPayload, user: ChatUser) =>
				thread.pressMeetingButton(payload, user) as Promise<MeetingOutcome>,
			pressCalendarChangeButton: (
				payload: CalendarChangeActionPayload,
				user: ChatUser,
			) =>
				thread.pressCalendarChangeButton(
					payload,
					user,
				) as Promise<CalendarChangeOutcome>,
			pressMeetingPrepButton: (
				payload: MeetingPrepActionPayload,
				user: ChatUser,
			) =>
				thread.pressMeetingPrepButton(
					payload,
					user,
				) as Promise<MeetingPrepPress>,
			receivePlannerResult: (webhook: PlannerWebhook) =>
				thread.receivePlannerResult(webhook) as Promise<ThreadPost[]>,
			receiveResult: (issue, envelope) =>
				thread.receiveResult(issue, envelope) as Promise<ThreadPost[]>,
			receiveGitHubEvent: (issue, event) =>
				thread.receiveGitHubEvent(issue, event) as Promise<ThreadPost[]>,
		};
	}
}
