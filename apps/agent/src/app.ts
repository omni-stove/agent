import type { CardElement } from "chat";
import { type Context, Hono } from "hono";
import {
	DISCORD_WEBHOOK_PATH,
	type DiscordGatewayHandle,
	discordGatewayFor,
} from "./agents/discord-gateway-handle";
import { publicChannelCheckFrom } from "./api-tokens/checks";
import { bookingScreenshotRoutes } from "./bookings/screenshots";
import type { ChatChannel } from "./channels/resolver";
import { GATEWAY_TOKEN_HEADER } from "./chat/discord-signature";
import type { ChannelPost } from "./chat/ingress";
import { chatPlatform } from "./chat/platforms";
import { missingSecrets } from "./chat/platforms/types";
import { botTeamId, slackRequestTeam } from "./chat/slack-team";
import { slackJoinCallback } from "./checklists/events";
import { type FreeeOAuthDeps, freeeOAuth } from "./freee/oauth";
import { gitHubClientFor } from "./github/client";
import { type AppGitHub, githubWebhook } from "./github-events/webhook";
import { type GoogleOAuthDeps, googleOAuth } from "./google/oauth";
import { DEFAULT_LOCALE } from "./i18n/locale";
import type { ImapConnect } from "./imap/client";
import { type ImapFormDeps, imapForm, imapLoginCheck } from "./imap/form";
import type { InvestigationSettledListener } from "./investigations/settled";
import {
	d1InvestigationsWebhookStores,
	type InvestigationsWebhookStores,
	investigationsWebhook,
} from "./investigations/webhook";
import type { MailReplyPoster } from "./mail-replies/types";
import { mailReplyFlowFor } from "./mail-replies/worker";
import {
	type MicrosoftMailOAuthDeps,
	microsoftMailOAuth,
} from "./microsoft/mail-oauth";
import { D1RunLedger } from "./notify/runs";
import { plannerApi } from "./planner/api";
import type { PlannerWebhook } from "./planner/types";
import { plannerWebhook } from "./planner/webhook";
import {
	d1ProposalsWebhookStores,
	type ProposalsWebhookStores,
	proposalsWebhook,
} from "./proposals/webhook";
import { relayChannelCheckFor } from "./relays/channels";
import {
	d1ReleaseDemosWebhookStores,
	type ReleaseDemosWebhookStores,
	releaseDemosWebhook,
} from "./release-demos/webhook";
import type { ActionsKeySource } from "./results/oidc";
import { resultsWebhook } from "./results/webhook";
import { watchedLedger } from "./runs/watch";
import { disabledGroupsFor, settingsStoreFor } from "./settings/store";
import type { AgentStatus } from "./status";
import {
	type ApiTurnJob,
	d1TurnApiStores,
	type TurnApiChecks,
	type TurnApiDeps,
	turnApi,
} from "./turn-api/route";
import type {
	ChatUser,
	Env,
	GitHubOperations,
	IssueThreadLink,
	RepoName,
	StalledPullRequestNotice,
	ThreadGitHubEvent,
	UnattendedRunInput,
	WorkflowResultEnvelope,
} from "./types";
import { adminRosterFor, anyAdmin, rootAdminCheckFor } from "./users/admins";
import { membershipFor } from "./users/membership";

/**
 * Each chat platform's webhooks post here, under its name (Slack's Events API, Interactivity and slash commands all
 * post to `/webhooks/slack`, one Request URL for all).
 */
export const CHAT_WEBHOOK_PATH = "/webhooks/:platform";

/** What the Worker's routes need of the ingress Agent (`IngressAgent`, instance `default`). */
export interface Ingress {
	/** Hands a chat platform's webhook request, already verified, to the Chat SDK and returns its response. */
	fetch(request: Request): Promise<Response>;
	/** Hands a planner result to the thread `threadId` and posts what comes of it there. */
	receivePlannerResult(
		threadId: string,
		webhook: PlannerWebhook,
	): Promise<void>;
	/** Hands a workflow's result about `issue` to its thread and posts what comes of it there. */
	receiveResult(
		issue: IssueThreadLink,
		envelope: WorkflowResultEnvelope,
	): Promise<void>;
	/** Hands a GitHub App event about `issue` to its thread and posts what comes of it there. */
	receiveGitHubEvent(
		issue: IssueThreadLink,
		event: ThreadGitHubEvent,
	): Promise<void>;
	/** Tells the channels bound to the repo that CI Gate left a PR no thread follows for a person. */
	notifyStalledPullRequest(notice: StalledPullRequestNotice): Promise<void>;
	/** Has the open PRs of `repo` checked for conflicts shortly, after a PR was merged into it. */
	watchConflicts(repo: RepoName): Promise<void>;
	/**
	 * Posts `card` at the top level of `channel`, outside of any thread, and returns the thread ID of the replies to
	 * it and its message ID (`ChatIngress.postCardToChannel`); a proposal's card is posted through this.
	 */
	postCardToChannel(
		channel: ChatChannel,
		card: CardElement,
	): Promise<ChannelPost>;
	/** Deletes the post `messageId` that {@link postCardToChannel} made in `channel`. */
	deleteFromChannel(channel: ChatChannel, messageId: string): Promise<void>;
	/** Posts `card` in the thread `threadId`; a remade release demo's card is posted through this. */
	postCardToThread(threadId: string, card: CardElement): Promise<void>;
	/** Posts Markdown in the thread `threadId`. */
	postToThread(threadId: string, markdown: string): Promise<void>;
	/**
	 * Posts Markdown at the top level of `channel` and returns the thread ID of the replies to it; the API's turns are
	 * posted through this.
	 */
	postToChannel(channel: ChatChannel, markdown: string): Promise<string>;
	/** Runs a prompt no one watches in its thread (`ThreadSession.runUnattended`) and returns what to post. */
	runUnattended(input: UnattendedRunInput): Promise<string | null>;
	/** Takes a turn the API posted, to run it to the end after the response (`IngressAgent.takeApiTurn`). */
	takeApiTurn(job: ApiTurnJob): Promise<void>;
	/** Starts the periodic reconciliation of runs, if it is not running already. */
	watchRuns(): Promise<void>;
	/**
	 * Takes a Slack `team_join` or `member_joined_channel` callback (`slackJoinCallback`) to start the checklists it
	 * triggers after the response (`IngressAgent.receiveSlackJoin`).
	 */
	receiveSlackJoin(payload: Record<string, unknown>): Promise<void>;
	/** Completes the checklists' steps that `user`'s link of `kind` completes (`IngressAgent.checkChecklistLink`). */
	checkChecklistLink(user: ChatUser, kind: "github" | "google"): Promise<void>;
	status(): Promise<AgentStatus>;
}

/** What {@link createApp} reaches besides the ingress Agent; each defaults to the environment's own. */
export interface AppDeps {
	/** What the result and GitHub webhooks read from GitHub. Defaults to the agent App's `GitHubClient`. */
	githubFor?: (env: Env) => AppGitHub;
	/** The keys that sign the result senders' OIDC tokens. Defaults to GitHub Actions'. */
	keys?: ActionsKeySource;
	/** What the Google linking routes reach. Defaults to Google's token endpoint and the clock. */
	google?: GoogleOAuthDeps;
	/** What the freee linking routes reach. Defaults to freee's token endpoint and API, and the clock. */
	freee?: FreeeOAuthDeps;
	/** What the Outlook linking routes reach. Defaults to Entra ID's token endpoint, Graph and the clock. */
	microsoft?: MicrosoftMailOAuthDeps;
	/**
	 * Opens IMAP's TLS connections (`workersImapConnect` in the Worker): the IMAP form tries a sign-in with it
	 * (`imapLoginCheck`), and the mail replies read IMAP mailboxes with it. Without it the IMAP form is not served and
	 * no IMAP mailbox is read, as `cloudflare:sockets` only loads in the Workers runtime.
	 */
	imapConnect?: ImapConnect;
	/** Overrides what the IMAP form reaches; defaults to the sign-in of {@link AppDeps.imapConnect} and the clock. */
	imapForm?: ImapFormDeps;
	/** Returns the workspace ID `SLACK_BOT_TOKEN` belongs to. Defaults to Slack's `auth.test` ({@link botTeamId}). */
	slackTeam?: (env: Env) => Promise<string>;
	/**
	 * Returns the Durable Object holding the Discord Gateway's connection, or `null` while Discord is off. Defaults
	 * to the `DISCORD_GATEWAY` binding's ({@link discordGatewayFor}).
	 */
	discordGateway?: (env: Env) => DiscordGatewayHandle | null;
	/** What the proposals webhook files the proposals' issues with. Defaults to the agent App's `GitHubClient`. */
	proposalsGitHubFor?: (env: Env) => GitHubOperations;
	/** Where the proposals webhook reads and records. Defaults to D1 ({@link d1ProposalsWebhookStores}). */
	proposalsStoresFor?: (env: Env) => ProposalsWebhookStores;
	/** What the release demos webhook dispatches release-demo.yml with. Defaults to the agent App's `GitHubClient`. */
	releaseDemosGitHubFor?: (
		env: Env,
	) => Pick<GitHubOperations, "dispatchWorkflow">;
	/** Where the release demos webhook reads and records. Defaults to D1 ({@link d1ReleaseDemosWebhookStores}). */
	releaseDemosStoresFor?: (env: Env) => ReleaseDemosWebhookStores;
	/** Where the investigations webhook reads and records. Defaults to D1 ({@link d1InvestigationsWebhookStores}). */
	investigationsStoresFor?: (env: Env) => InvestigationsWebhookStores;
	/**
	 * What the investigations webhook tells of each question it settles, posting through `poster` (the ingress Agent).
	 * Defaults to the mail replies' ({@link mailReplySettledListener}), which carries a mail waiting for the answer on
	 * to its draft.
	 */
	investigationSettledFor?: (
		env: Env,
		poster: MailReplyPoster,
	) => InvestigationSettledListener;
	/** Where `POST /api/turns` reads its tokens and records its turns. Defaults to D1 ({@link d1TurnApiStores}). */
	turnApiStoresFor?: (env: Env) => Pick<TurnApiDeps, "tokens" | "turns">;
	/**
	 * What `POST /api/turns` asks of a token on every request. Defaults to the agent's admins, `membershipFor`, the
	 * platforms' channel APIs and the settings in D1 ({@link turnApiChecksFor}).
	 */
	turnApiChecksFor?: (env: Env) => TurnApiChecks;
}

/**
 * Returns what `POST /api/turns` asks of a token on every request, over the Worker's environment: whether its issuer
 * is an admin (`anyAdmin`) and may use the agent (`membershipFor`), whether its channel is public (the check
 * `channel_post` uses) and has the `api` tool group on. A setting that cannot be read refuses the token.
 */
export function turnApiChecksFor(env: Env): TurnApiChecks {
	const settings = settingsStoreFor(env);
	return {
		isAdmin: anyAdmin(rootAdminCheckFor(env), adminRosterFor(env)),
		mayUse: membershipFor(env),
		isPublic: publicChannelCheckFrom(relayChannelCheckFor(env)),
		async allowsApi(channel) {
			try {
				const [deployment, ofChannel] = await Promise.all([
					settings.disabledTools(),
					settings.channelDisabledTools(channel),
				]);
				return !disabledGroupsFor(deployment, ofChannel, channel.platform).has(
					"api",
				);
			} catch (error) {
				console.error(
					`could not read whether the API is on in ${channel.platform} channel ${channel.channelId}`,
					error,
				);
				return false;
			}
		},
	};
}

/**
 * Returns the listener that carries a mail waiting for its question to the repo on to its draft, or ends it without
 * one, when the question settles (`MailReplyFlow.investigationSettled`), over the Worker's environment.
 *
 * @param imapConnect Opens IMAP's connections, for a mail in an IMAP mailbox; see `mailboxesFor`.
 */
export function mailReplySettledListener(
	env: Env,
	poster: MailReplyPoster,
	imapConnect?: ImapConnect,
): InvestigationSettledListener {
	return mailReplyFlowFor(env, { poster, imapConnect }).investigationSettled;
}

/**
 * Builds the Worker's HTTP routes:
 *
 * - `GET /`: the ingress Agent's {@link AgentStatus}; 200 when ready, 503 when a secret is missing or the
 *   Agent does not answer.
 * - `POST /webhooks/:platform`: a chat platform's webhooks (Slack: Events API, Interactivity and slash commands; Teams: the Bot
 *   Framework's activities; Discord: interactions, and the Gateway's events forwarded by `DiscordGateway`), passed
 *   to the ingress Agent once the platform's module verified them (`ChatPlatform.verifyWebhook`); 404 for a
 *   platform the agent does not talk on, 500 for one whose secrets are not all set. Slack's must also be sent from
 *   the workspace `SLACK_BOT_TOKEN` is installed in (403 otherwise). Slack's `team_join` and `member_joined_channel`
 *   go to the ingress Agent's {@link Ingress.receiveSlackJoin} instead of the Chat SDK, answered with an empty 200
 *   (500 when it cannot take them, for Slack to retry).
 * - `GET /oauth/google/callback` tells {@link Ingress.checkChecklistLink} of each Google account it links.
 * - While Discord is on, `GET /` and each verified Discord interaction also start the Discord Gateway's connection
 *   in the background, with the request's origin as where it forwards to: the Cron Trigger that keeps it up has no
 *   request to learn the Worker's URL from.
 * - `GET /api/planner/references[/{id}]` ({@link plannerApi}) and `POST /webhooks/planner`
 *   ({@link plannerWebhook}), whose results go to the ingress Agent.
 * - `POST /webhooks/results` ({@link resultsWebhook}) and `POST /webhooks/github` ({@link githubWebhook}),
 *   whose results and events go to the ingress Agent. A run they leave active in D1's `runs` starts the
 *   ingress Agent's reconciliation ({@link Ingress.watchRuns}).
 * - `POST /webhooks/proposals` ({@link proposalsWebhook}): proposer.yml's proposals, whose cards are posted to the
 *   repo's channel through the ingress Agent ({@link Ingress.postCardToChannel}).
 * - `POST /webhooks/release-demos` ({@link releaseDemosWebhook}): release-demo.yml's drafts and what came of them,
 *   whose cards and notices are posted to the repo's channel and the cards' threads through the ingress Agent.
 * - `POST /webhooks/investigations` ({@link investigationsWebhook}): investigator.yml's answers to the questions
 *   `ask_repo` and the mail replies dispatched, posted in the questions' threads through the ingress Agent
 *   ({@link Ingress.postToThread}). A mail waiting for the answer is then carried on to its draft after the response
 *   ({@link AppDeps.investigationSettledFor}).
 * - `GET` and `POST /oauth/google/start` and `GET /oauth/google/callback` ({@link googleOAuth}): a user's browser
 *   linking their Google account from the link `google_account`'s `connect` showed them alone.
 * - `GET` and `POST /oauth/freee/start` and `GET /oauth/freee/callback` ({@link freeeOAuth}): a user's browser linking
 *   their freee account from the link `freee`'s `connect` showed them alone.
 * - `GET` and `POST /oauth/microsoft/start` and `GET /oauth/microsoft/callback` ({@link microsoftMailOAuth}): a user's
 *   browser linking their Outlook mailbox from the link `mail`'s `connect` showed them alone.
 * - `GET` and `POST /imap/connect` ({@link imapForm}): the form with which a user registers an IMAP mailbox from the
 *   link `mail`'s `connect` showed them alone; served only with {@link AppDeps.imapConnect} or {@link AppDeps.imapForm}.
 * - `GET /bookings/screenshots/{bookingId}/{name}` ({@link bookingScreenshotRoutes}): the booking page's
 *   screenshot a booking card shows.
 * - `POST /api/turns` ({@link turnApi}): an outside program's request with an API token `api_token` issued, posted
 *   in the token's channel through the ingress Agent ({@link Ingress.postToChannel}) and run there as the token's
 *   issuer from the ingress Agent's schedule ({@link Ingress.takeApiTurn}).
 *
 * Kept apart from src/index.ts so that tests can build it under Node with a stand-in Agent: the entry
 * imports `agents`, which needs the Workers runtime (`cloudflare:workers`).
 *
 * @param ingressFor Returns the ingress Agent for the request's environment.
 */
export function createApp(
	ingressFor: (env: Env) => Ingress | Promise<Ingress>,
	deps: AppDeps = {},
): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();
	const gatewayFor = deps.discordGateway ?? discordGatewayFor;

	const startDiscordGateway = (c: Context<{ Bindings: Env }>): void => {
		let started: Promise<void>;
		try {
			const gateway = gatewayFor(c.env);
			if (gateway === null) {
				return;
			}
			started = gateway
				.ensureRunning(new URL(DISCORD_WEBHOOK_PATH, c.req.url).href)
				.catch((error: unknown) => {
					console.error("the Discord Gateway could not be started", error);
				});
		} catch (error) {
			console.error("the Discord Gateway could not be reached", error);
			return;
		}
		try {
			c.executionCtx.waitUntil(started);
		} catch {
			// Hono throws when the request has no ExecutionContext, as under Node in tests; the promise still runs.
		}
	};

	app.get("/", async (c) => {
		startDiscordGateway(c);
		try {
			const status = await (await ingressFor(c.env)).status();
			return c.json(status, status.ready ? 200 : 503);
		} catch (error) {
			console.error("the ingress Agent did not answer its status", error);
			return c.json({ ready: false, error: "the agent did not answer" }, 503);
		}
	});

	app.route("/", plannerApi());
	app.route(
		"/",
		plannerWebhook((env) => ({
			async receive(threadId, webhook) {
				await (await ingressFor(env)).receivePlannerResult(threadId, webhook);
			},
		})),
	);

	const ledgerFor = (env: Env) =>
		watchedLedger(new D1RunLedger(env.DB), async () => {
			await (await ingressFor(env)).watchRuns();
		});
	app.route(
		"/",
		resultsWebhook(
			(env) => ({
				async receiveResult(issue, envelope) {
					await (await ingressFor(env)).receiveResult(issue, envelope);
				},
			}),
			{ ledgerFor, githubFor: deps.githubFor, keys: deps.keys },
		),
	);
	app.route(
		"/",
		githubWebhook(
			(env) => ({
				async receiveGitHubEvent(issue, event) {
					await (await ingressFor(env)).receiveGitHubEvent(issue, event);
				},
				async notifyStalledPullRequest(notice) {
					await (await ingressFor(env)).notifyStalledPullRequest(notice);
				},
				async watchConflicts(repo) {
					await (await ingressFor(env)).watchConflicts(repo);
				},
			}),
			{ ledgerFor, githubFor: deps.githubFor },
		),
	);
	app.route(
		"/",
		proposalsWebhook(
			(env) => ({
				github:
					deps.proposalsGitHubFor?.(env) ??
					gitHubClientFor(env, () => DEFAULT_LOCALE),
				poster: {
					async post(channel, card) {
						return (await ingressFor(env)).postCardToChannel(channel, card);
					},
					async retract(channel, messageId) {
						await (await ingressFor(env)).deleteFromChannel(channel, messageId);
					},
				},
			}),
			deps.proposalsStoresFor ?? d1ProposalsWebhookStores,
		),
	);
	app.route(
		"/",
		releaseDemosWebhook(
			(env) => ({
				github:
					deps.releaseDemosGitHubFor?.(env) ??
					gitHubClientFor(env, () => DEFAULT_LOCALE),
				poster: {
					async postCard(channel, card) {
						return (
							await (await ingressFor(env)).postCardToChannel(channel, card)
						).threadId;
					},
					async postCardInThread(threadId, card) {
						await (await ingressFor(env)).postCardToThread(threadId, card);
					},
					async post(threadId, markdown) {
						await (await ingressFor(env)).postToThread(threadId, markdown);
					},
				},
			}),
			deps.releaseDemosStoresFor ?? d1ReleaseDemosWebhookStores,
		),
	);
	app.route(
		"/",
		investigationsWebhook(
			(env) => ({
				poster: {
					async post(threadId, markdown) {
						await (await ingressFor(env)).postToThread(threadId, markdown);
					},
				},
			}),
			deps.investigationsStoresFor ?? d1InvestigationsWebhookStores,
			(env) => {
				const poster: MailReplyPoster = {
					async postToChannel(channel, markdown) {
						return (await ingressFor(env)).postToChannel(channel, markdown);
					},
					async postToThread(threadId, markdown) {
						await (await ingressFor(env)).postToThread(threadId, markdown);
					},
				};
				return deps.investigationSettledFor === undefined
					? mailReplySettledListener(env, poster, deps.imapConnect)
					: deps.investigationSettledFor(env, poster);
			},
		),
	);
	app.route(
		"/",
		googleOAuth({
			linked: async (env, user) =>
				(await ingressFor(env)).checkChecklistLink(user, "google"),
			...deps.google,
		}),
	);
	app.route("/", freeeOAuth(deps.freee));
	app.route("/", microsoftMailOAuth(deps.microsoft));
	const imapFormDeps =
		deps.imapForm ??
		(deps.imapConnect === undefined
			? undefined
			: { checkLogin: imapLoginCheck(deps.imapConnect) });
	if (imapFormDeps !== undefined) {
		app.route("/", imapForm(imapFormDeps));
	}
	app.route("/", bookingScreenshotRoutes());
	app.route(
		"/",
		turnApi((env) => ({
			...(deps.turnApiStoresFor ?? d1TurnApiStores)(env),
			poster: {
				async postToChannel(channel, markdown) {
					return (await ingressFor(env)).postToChannel(channel, markdown);
				},
				async postToThread(threadId, markdown) {
					await (await ingressFor(env)).postToThread(threadId, markdown);
				},
			},
			async run(input) {
				return (await ingressFor(env)).runUnattended(input);
			},
			async defer(job) {
				await (await ingressFor(env)).takeApiTurn(job);
			},
			checks: (deps.turnApiChecksFor ?? turnApiChecksFor)(env),
		})),
	);

	// Hono tries routes in the order they are added, and this one also matches /webhooks/planner, results, github,
	// proposals, release-demos and investigations; added last, it only takes what they leave.
	app.post(CHAT_WEBHOOK_PATH, async (c) => {
		const platform = chatPlatform(c.req.param("platform"));
		if (platform === null) {
			return c.json({ error: "unknown chat platform" }, 404);
		}
		const missing = missingSecrets(platform, c.env);
		if (missing.length > 0) {
			console.error(
				`${missing.join(", ")} not set; refusing ${platform.name} requests`,
			);
			return c.json(
				{ error: `the ${platform.name} webhook is not configured` },
				500,
			);
		}
		const body = new Uint8Array(await c.req.arrayBuffer());
		const verdict = await platform.verifyWebhook(
			{ headers: c.req.raw.headers, body },
			c.env,
		);
		if (!verdict.ok) {
			return c.json({ error: verdict.error }, verdict.status);
		}
		// The signature only proves the request came through this Slack app: were the app ever distributed to
		// another workspace, that workspace's members would get answers built from this one's data. It lives here
		// rather than in `verifyWebhook` because the workspace lookup is injected through `deps`.
		if (platform.name === "slack") {
			const team = slackRequestTeam(body, c.req.header("Content-Type"));
			if (team.kind !== "verification") {
				let expected: string;
				try {
					expected = await (deps.slackTeam ?? defaultSlackTeam)(c.env);
				} catch (error) {
					console.error(
						"the bot token's workspace could not be looked up",
						error,
					);
					return c.json(
						{ error: "the Slack workspace could not be checked" },
						500,
					);
				}
				if (team.kind !== "team" || team.teamId !== expected) {
					console.warn(
						`refused a Slack request from workspace ${team.kind === "team" ? team.teamId : "(none)"}`,
					);
					return c.json({ error: "this workspace is not served" }, 403);
				}
			}
		}
		// The Chat SDK hands no join to the agent, so the checklists read it here; the ingress Agent only schedules it,
		// so that Slack is answered within its 3 seconds, and its retry of the same event starts each checklist once.
		if (platform.name === "slack") {
			const join = slackJoinCallback(body, c.req.header("Content-Type"));
			if (join !== null) {
				try {
					await (await ingressFor(c.env)).receiveSlackJoin(join);
				} catch (error) {
					console.error(
						"the ingress Agent could not take a Slack join",
						error,
					);
					return c.json({ error: "the agent could not take the event" }, 500);
				}
				return c.body(null, 200);
			}
		}
		// Events the Gateway forwarded mean it is already up; calling back into its Durable Object for each would only
		// add a round trip per message.
		if (
			platform.name === "discord" &&
			!c.req.raw.headers.has(GATEWAY_TOKEN_HEADER)
		) {
			startDiscordGateway(c);
		}
		// The body was consumed above, so the adapter gets a copy with the same bytes and headers.
		const forwarded = new Request(c.req.url, {
			method: "POST",
			headers: c.req.raw.headers,
			body,
		});
		try {
			return await (await ingressFor(c.env)).fetch(forwarded);
		} catch (error) {
			console.error(
				`the ingress Agent failed on a ${platform.name} request`,
				error,
			);
			return c.json({ error: "the agent could not take the request" }, 500);
		}
	});

	return app;
}

function defaultSlackTeam(env: Env): Promise<string> {
	return botTeamId(env.SLACK_BOT_TOKEN ?? "");
}
