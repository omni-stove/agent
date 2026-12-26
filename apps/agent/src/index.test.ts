import {
	createHmac,
	generateKeyPairSync,
	sign as signBytes,
} from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { CardElement } from "chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DISCORD_GATEWAY_NAME,
	type DiscordGatewayHandle,
	discordGatewayFor,
} from "./agents/discord-gateway-handle";
import type { SqlRun } from "./agents/thread-schema";
import { ThreadSession } from "./agents/thread-session";
import { createApp } from "./app";
import { ConfigChannelResolver } from "./channels/resolver";
import { GATEWAY_TOKEN_HEADER } from "./chat/discord-signature";
import {
	DISCORD_BOT_ID,
	type DiscordForwarded,
	type DiscordInteraction,
	fakeDiscordChat,
	fakeTeamsChat,
	TEAMS_BOT_ID,
	type TeamsActivity,
	teamsPart,
} from "./chat/fake-chat.test-helper";
import {
	BOT_USER_ID,
	fakeSlackChat,
	isCard,
	type SlackOutbound,
	type SlackReaction,
} from "./chat/fake-slack.test-helper";
import { ChatIngress, type ThreadPoster } from "./chat/ingress";
import { chatPlatform } from "./chat/platforms";
import type { MessagesClient } from "./conversation/conversation";
import { conversationWords } from "./conversation/conversation-messages";
import { fakeD1, registerUsersIn } from "./d1.test-helper";
import { GitHubClient } from "./github/client";
import {
	API_URL,
	fakeGitHub,
	generateAppKey,
} from "./github/fake-github.test-helper";
import { parentIssueBody } from "./github/parent-issue";
import type { BusyInterval } from "./google/calendar";
import { googleCredentialsFor } from "./google/credentials";
import { GOOGLE_TOKEN_URL } from "./google/token-endpoint";
import { googleFileWriterFor } from "./google/writer";
import { estimateCostUsd } from "./metrics/pricing";
import { NotionApiPageWriter } from "./notion/writer";
import type { PlannerResult, PlannerWebhook } from "./planner/types";
import type { PreviewTarget } from "./preview/store";
import { mergedMessage, pullRequestMessage } from "./progress/messages";
import { postMergedPullRequests } from "./pulls/digest";
import { ANSWERS_HEADING } from "./questions/comment";
import { ThreadStore } from "./questions/store";
import { threadDatabase, twoQuestions } from "./questions/thread.test-helper";
import { referenceReaderFor } from "./references/reader";
import type { ReminderTarget } from "./reminders/reminders";
import {
	actionsToken,
	localKeys,
	signingKey,
} from "./results/oidc.test-helper";
import type { IssueWorkerResult } from "./results/types";
import { agentStatus } from "./status";
import { DEFAULT_CONVERSATION_MODEL } from "./tools";
import type { Env, Platform, WorkflowResultEnvelope } from "./types";

const SLACK_SIGNING_SECRET = "slack-signing-secret";
/** Stands in for GitHub Actions' OIDC key: the fixtures' `acme/app` is not omni-stove's, so tokens override `repository_owner`. */
const ACTIONS_KEY = signingKey("github-actions");
const AGENT_WEBHOOK_SECRET = "planner-webhook-secret";
const GITHUB_WEBHOOK_SECRET = "github-webhook-secret";
const APP_BOT_LOGIN = "omni-stove-agent[bot]";
const CHANNEL = "C0DEV";
const THREAD_TS = "1700000000.000100";
const THREAD_ID = `slack:${CHANNEL}:${THREAD_TS}`;
const THREAD_URL = `https://slack.com/archives/${CHANNEL}/p1700000000000100`;
const PARENT_URL = "https://github.com/acme/app/issues/12";
const ALICE = "U0ALICE";
const MALLORY = "U0MALLORY";
const ORIGIN = "https://agent.example.com";
const PLANNER_API_TOKEN = "planner-api-token";
const NOTION_TOKEN = "ntn_test";
const GOOGLE_CLIENT_ID = "client-123.apps.googleusercontent.com";
const GOOGLE_CODE = "4/code-alice";
const GOOGLE_REFRESH_TOKEN = "1//refresh-alice";
const GOOGLE_ACCESS_TOKEN = "ya29.alice";
const GOOGLE_DOC_ID = "DOC1";
const GOOGLE_DOC_URL = `https://docs.google.com/document/d/${GOOGLE_DOC_ID}/edit`;
const GOOGLE_DOC_MARKDOWN = "# 決済の仕様\n\n返金は 30 日以内";
const NOTION_PAGE_UUID = "01234567-89ab-cdef-0123-456789abcdef";
const NOTION_URL = `https://www.notion.so/acme/Spec-${NOTION_PAGE_UUID.replaceAll("-", "")}`;
const NEW_NOTION_PAGE_UUID = "fedcba98-7654-3210-fedc-ba9876543210";
const NEW_NOTION_PAGE_URL = `https://www.notion.so/acme/Minutes-${NEW_NOTION_PAGE_UUID.replaceAll("-", "")}`;
const NEW_GOOGLE_DOC_ID = "NEWDOC1";
const NEW_GOOGLE_DOC_URL = `https://docs.google.com/document/d/${NEW_GOOGLE_DOC_ID}/edit?usp=drivesdk`;

const { privateKey } = generateAppKey();

type Scripted = Pick<Anthropic.Messages.Message, "content" | "stop_reason">;

/** A Messages API that answers with `script` in order and keeps every request. */
function scriptedMessages(script: Scripted[]) {
	const requests: Anthropic.Messages.MessageCreateParamsNonStreaming[] = [];
	const client: MessagesClient = {
		async create(params) {
			requests.push(structuredClone(params));
			const next = script.shift();
			if (next === undefined) {
				throw new Error("no scripted response left");
			}
			return {
				id: `msg_${requests.length}`,
				type: "message",
				role: "assistant",
				model: params.model,
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
				...next,
			} as unknown as Anthropic.Messages.Message;
		},
	};
	return { client, requests };
}

function toolUse(name: string, input: unknown): Scripted {
	return {
		content: [{ type: "tool_use", id: "toolu_1", name, input }],
		stop_reason: "tool_use",
	} as unknown as Scripted;
}

function text(value: string): Scripted {
	return {
		content: [{ type: "text", text: value, citations: null }],
		stop_reason: "end_turn",
	} as unknown as Scripted;
}

/**
 * Google (its token endpoint and the Drive API) and the Notion API the materials are read from and documents are
 * created in, in one `fetch`.
 *
 * Google gives alice's account for {@link GOOGLE_CODE}, then access tokens for her refresh token, with which
 * Drive serves the document {@link GOOGLE_DOC_ID} and takes uploads, creating {@link NEW_GOOGLE_DOC_ID}. Notion
 * has the page {@link NOTION_PAGE_UUID}, shared with the integration only once `notion.shared` is set, and
 * creates {@link NEW_NOTION_PAGE_UUID} under it. `created` keeps each creation's request.
 */
function fakeSources() {
	const notion = { shared: false };
	const created: {
		notion: unknown[];
		google: { contentType: string | null; body: string }[];
		permissions: unknown[];
	} = { notion: [], google: [], permissions: [] };
	const json = (body: unknown, status = 200) => Response.json(body, { status });
	const notionNotFound = {
		object: "error",
		status: 404,
		code: "object_not_found",
		message: "Could not find the page",
	};
	const googleNotFound = {
		error: { code: 404, errors: [{ reason: "notFound" }] },
	};
	const notFound = (url: URL): Response =>
		url.hostname === "api.notion.com"
			? json(notionNotFound, 404)
			: json(googleNotFound, 404);
	const base64url = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	const idToken = (claims: Record<string, unknown>) =>
		`${base64url({ alg: "RS256", kid: "k" })}.${base64url(claims)}.signature`;
	const scope = [
		"openid",
		"https://www.googleapis.com/auth/userinfo.email",
		"https://www.googleapis.com/auth/drive.readonly",
		"https://www.googleapis.com/auth/spreadsheets.readonly",
	].join(" ");

	const token = (form: URLSearchParams): Response => {
		if (
			form.get("grant_type") === "authorization_code" &&
			form.get("code") === GOOGLE_CODE &&
			(form.get("code_verifier") ?? "") !== ""
		) {
			return json({
				access_token: "ya29.first",
				expires_in: 3599,
				refresh_token: GOOGLE_REFRESH_TOKEN,
				scope,
				token_type: "Bearer",
				id_token: idToken({
					iss: "https://accounts.google.com",
					aud: GOOGLE_CLIENT_ID,
					sub: "1234",
					email: "alice@example.com",
					email_verified: true,
				}),
			});
		}
		if (
			form.get("grant_type") === "refresh_token" &&
			form.get("refresh_token") === GOOGLE_REFRESH_TOKEN
		) {
			return json({
				access_token: GOOGLE_ACCESS_TOKEN,
				expires_in: 3599,
				scope,
				token_type: "Bearer",
			});
		}
		return json({ error: "invalid_grant" }, 400);
	};

	const drive = (
		url: URL,
		authorization: string | null,
		init: RequestInit | undefined,
	): Response => {
		if (authorization !== `Bearer ${GOOGLE_ACCESS_TOKEN}`) {
			return json({ error: { code: 401, status: "UNAUTHENTICATED" } }, 401);
		}
		if (
			init?.method === "POST" &&
			url.pathname === "/upload/drive/v3/files" &&
			url.searchParams.get("uploadType") === "multipart"
		) {
			const body = String(init.body);
			created.google.push({
				contentType: new Headers(init.headers).get("Content-Type"),
				body,
			});
			const metadata = /\{"name":.*\}/.exec(body)?.[0] ?? "{}";
			return json({
				id: NEW_GOOGLE_DOC_ID,
				name: (JSON.parse(metadata) as { name?: string }).name,
				webViewLink: NEW_GOOGLE_DOC_URL,
			});
		}
		if (
			url.pathname === "/drive/v3/about" &&
			url.searchParams.get("fields") === "user(emailAddress)"
		) {
			return json({ user: { emailAddress: "alice@example.com" } });
		}
		if (
			init?.method === "POST" &&
			url.pathname === `/drive/v3/files/${NEW_GOOGLE_DOC_ID}/permissions`
		) {
			created.permissions.push(JSON.parse(String(init.body)));
			return json({ id: "P1" });
		}
		const file = `/drive/v3/files/${GOOGLE_DOC_ID}`;
		if (url.pathname === file) {
			return json({
				id: GOOGLE_DOC_ID,
				name: "決済の仕様",
				mimeType: "application/vnd.google-apps.document",
			});
		}
		if (
			url.pathname === `${file}/export` &&
			url.searchParams.get("mimeType") === "text/markdown"
		) {
			return new Response(GOOGLE_DOC_MARKDOWN, {
				headers: { "Content-Type": "text/markdown" },
			});
		}
		return notFound(url);
	};

	const notionApi = (
		url: URL,
		authorization: string | null,
		init: RequestInit | undefined,
	): Response => {
		expect(authorization).toBe(`Bearer ${NOTION_TOKEN}`);
		if (!notion.shared) {
			return notFound(url);
		}
		if (init?.method === "POST" && url.pathname === "/v1/pages") {
			const body = JSON.parse(String(init.body)) as {
				parent?: { page_id?: string };
			};
			if (body.parent?.page_id !== NOTION_PAGE_UUID) {
				return notFound(url);
			}
			created.notion.push(body);
			return json({
				object: "page",
				id: NEW_NOTION_PAGE_UUID,
				url: NEW_NOTION_PAGE_URL,
			});
		}
		if (url.pathname === `/v1/pages/${NOTION_PAGE_UUID}`) {
			return json({
				object: "page",
				id: NOTION_PAGE_UUID,
				properties: {
					Name: {
						id: "title",
						type: "title",
						title: [{ plain_text: "通知の仕様" }],
					},
				},
			});
		}
		if (url.pathname === `/v1/blocks/${NOTION_PAGE_UUID}/children`) {
			return json({
				object: "list",
				results: [
					{
						object: "block",
						id: "block-1",
						type: "paragraph",
						has_children: false,
						paragraph: { rich_text: [{ plain_text: "1 日 1 回まで" }] },
					},
				],
				has_more: false,
				next_cursor: null,
			});
		}
		return notFound(url);
	};

	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		const authorization = new Headers(init?.headers).get("Authorization");
		if (url.href === GOOGLE_TOKEN_URL) {
			return token(new URLSearchParams(String(init?.body)));
		}
		if (url.hostname === "www.googleapis.com") {
			return drive(url, authorization, init);
		}
		if (url.hostname === "api.notion.com") {
			return notionApi(url, authorization, init);
		}
		throw new Error(`unexpected request to ${url.href}`);
	}) as typeof globalThis.fetch;
	return { fetch, notion, created };
}

/** An R2 bucket in memory, with the `put` the ledger writes originals with and the `get` the planner API reads. */
function fakeBucket() {
	const objects = new Map<string, Uint8Array>();
	return {
		objects,
		bucket: {
			async put(key: string, value: string | Uint8Array) {
				objects.set(
					key,
					typeof value === "string" ? new TextEncoder().encode(value) : value,
				);
				return null;
			},
			async get(key: string) {
				const bytes = objects.get(key);
				return bytes === undefined
					? null
					: { body: new Blob([bytes]).stream(), size: bytes.byteLength };
			},
		},
	};
}

/**
 * The Worker's routes with every external API swapped out: Slack and the Chat SDK by {@link fakeSlackChat},
 * GitHub by {@link fakeGitHub} under the real {@link GitHubClient}, Google and Notion by {@link fakeSources},
 * the Messages API by `script`, D1 and each thread's SQLite by node:sqlite, R2 by {@link fakeBucket}.
 * Everything between them is the code the Worker runs.
 */
function setup(script: Scripted[], envOverrides: Partial<Env> = {}) {
	const { db, sqlite } = fakeD1();
	registerUsersIn(sqlite, [
		{ platform: "slack", userId: ALICE, githubLogin: "alice-gh" },
	]);
	const snapshots = fakeBucket();
	const sources = fakeSources();
	const env = {
		DB: db,
		SNAPSHOTS: snapshots.bucket,
		SLACK_BOT_TOKEN: "xoxb-test",
		SLACK_SIGNING_SECRET,
		ANTHROPIC_API_KEY: "sk-ant-test",
		AGENT_GH_APP_ID: "12345",
		AGENT_GH_APP_PRIVATE_KEY: privateKey,
		AGENT_API_TOKEN: PLANNER_API_TOKEN,
		AGENT_WEBHOOK_SECRET,
		GITHUB_WEBHOOK_SECRET,
		NOTION_TOKEN,
		GOOGLE_OAUTH_CLIENT_ID: GOOGLE_CLIENT_ID,
		GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
		GOOGLE_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
		...envOverrides,
	} as unknown as Env;
	const github = fakeGitHub({
		"GET /app": { status: 200, body: { slug: "omni-stove-agent" } },
		"POST /repos/acme/app/issues/21/comments": {
			status: 201,
			body: { html_url: "https://github.com/acme/app/pull/21#issuecomment-2" },
		},
		"POST /repos/acme/app/issues/13/comments": {
			status: 201,
			body: {
				html_url: "https://github.com/acme/app/issues/13#issuecomment-3",
			},
		},
		"DELETE /repos/acme/app/issues/13/labels/implementation": {
			status: 200,
			body: [],
		},
		"POST /repos/acme/app/issues/13/labels": { status: 200, body: [] },
		"POST /repos/acme/app/issues": {
			status: 201,
			body: { number: 12, html_url: PARENT_URL },
		},
		"POST /repos/acme/app/issues/12/assignees": {
			status: 201,
			body: { number: 12 },
		},
		"POST /repos/acme/app/issues/12/comments": {
			status: 201,
			body: { html_url: `${PARENT_URL}#issuecomment-1` },
		},
		"DELETE /repos/acme/app/issues/12/labels/planning": {
			status: 200,
			body: [],
		},
		"POST /repos/acme/app/issues/12/labels": { status: 200, body: [] },
	});
	const client = new GitHubClient({
		appId: env.AGENT_GH_APP_ID,
		privateKey,
		fetch: github.fetch,
		apiUrl: API_URL,
		locale: () => "ja",
	});
	const api = scriptedMessages(script);
	const channels = new ConfigChannelResolver({
		channels: [{ platform: "slack", channelId: CHANNEL, repo: "acme/app" }],
	});
	const databases = new Map<string, SqlRun>();
	const sessions = new Map<string, ThreadSession>();
	/** The previews the threads were asked to shoot, in order; Browser Rendering does not run here. */
	const previews: { target: PreviewTarget; prUrl: string }[] = [];
	/** The requesters' busy intervals the threads read before a reminder; `null` is no Google link. */
	const calendar: { busy: BusyInterval[] | null } = { busy: null };
	/** The reminders the threads scheduled again, in order. */
	const scheduled: { at: Date; target: ReminderTarget }[] = [];
	/** The `action_token`s the threads searched Slack with, in order. */
	const searchTokens: (string | null)[] = [];
	const slack = fakeSlackChat();
	const ingress = new ChatIngress({
		threads: async (threadId) => {
			let session = sessions.get(threadId);
			if (session === undefined) {
				const run = threadDatabase();
				databases.set(threadId, run);
				session = new ThreadSession({
					env,
					run,
					threadId,
					schedule: async (at, target) => {
						scheduled.push({ at, target });
					},
					scheduleNotice: async () => "notice",
					cancelNotice: async () => false,
					freeBusy: { busyIntervals: async () => calendar.busy },
					chatSearch: {
						slack: {
							search: async (_query, _requester, actionToken) => {
								searchTokens.push(actionToken);
								return [];
							},
						},
					},
					github: client,
					messages: api.client,
					channels,
					reader: referenceReaderFor(env, {
						fetch: sources.fetch,
						locale: () => "ja",
					}),
					notionWriter: new NotionApiPageWriter({
						token: env.NOTION_TOKEN,
						fetch: sources.fetch,
						locale: () => "ja",
					}),
					googleWriter: googleFileWriterFor(env, {
						fetch: sources.fetch,
						locale: () => "ja",
					}),
					capturePreview: async (target, prUrl) => {
						previews.push({ target, prUrl });
						return {
							kind: "markdown",
							text: `preview ${target.environmentUrl} ${target.paths.join(" ")}`,
						};
					},
				});
				sessions.set(threadId, session);
			}
			return session;
		},
		poster: () => slack.poster,
		origin: () => ORIGIN,
	});
	slack.connect(ingress);
	let watchRuns = 0;
	const app = createApp(
		() => ({
			fetch: (request) => slack.fetch(request),
			receivePlannerResult: (threadId, webhook) =>
				ingress.deliverPlannerResult(threadId, webhook),
			receiveResult: (issue, envelope) =>
				ingress.deliverResult(issue, envelope),
			receiveGitHubEvent: (issue, event) =>
				ingress.deliverGitHubEvent(issue, event),
			notifyStalledPullRequest: async () => {},
			watchConflicts: async () => {},
			postCardToChannel: (channel, card) =>
				ingress.postCardToChannel(channel, card),
			deleteFromChannel: (channel, messageId) =>
				ingress.deleteFromChannel(channel, messageId),
			postCardToThread: (threadId, card) => ingress.postCard(threadId, card),
			postToThread: (threadId, markdown) => ingress.post(threadId, markdown),
			postToChannel: (channel, markdown) =>
				ingress.postToChannel(channel, { markdown }),
			runUnattended: async () => null,
			takeApiTurn: async () => {},
			watchRuns: async () => {
				watchRuns += 1;
			},
			receiveSlackJoin: async () => {},
			checkChecklistLink: async () => {},
			status: async () => agentStatus("default", env),
		}),
		{
			githubFor: () => client,
			keys: localKeys(ACTIONS_KEY),
			google: { fetch: sources.fetch },
			slackTeam: async () => "T0ACME",
		},
	);

	const slackRequest = (
		body: string,
		contentType: string,
		options: { secret?: string; timestamp?: number } = {},
	) => {
		const timestamp = String(
			options.timestamp ?? Math.floor(Date.now() / 1000),
		);
		const key = options.secret ?? SLACK_SIGNING_SECRET;
		const signature = createHmac("sha256", key)
			.update(`v0:${timestamp}:${body}`)
			.digest("hex");
		return app.request(
			"https://agent.example.com/webhooks/slack",
			{
				method: "POST",
				headers: {
					"Content-Type": contentType,
					"X-Slack-Request-Timestamp": timestamp,
					"X-Slack-Signature": `v0=${signature}`,
				},
				body,
			},
			env,
		);
	};
	const mention = (
		user: string,
		said: string,
		event: { action_token?: string } = {},
	) =>
		slackRequest(
			JSON.stringify({
				type: "event_callback",
				team_id: "T0ACME",
				event_id: "Ev0001",
				event: {
					type: "app_mention",
					user,
					text: `<@${BOT_USER_ID}> ${said}`,
					channel: CHANNEL,
					ts: THREAD_TS,
					...event,
				},
			}),
			"application/json",
		);
	const say = (user: string, said: string) =>
		slackRequest(
			JSON.stringify({
				type: "event_callback",
				team_id: "T0ACME",
				event_id: "Ev0002",
				event: {
					type: "message",
					user,
					text: said,
					channel: CHANNEL,
					ts: "1700000200.000001",
					thread_ts: THREAD_TS,
				},
			}),
			"application/json",
		);
	const press = (user: string, messageId: string, button: CardButton) =>
		slackRequest(
			new URLSearchParams({
				payload: JSON.stringify({
					type: "block_actions",
					team: { id: "T0ACME" },
					user: { id: user },
					channel: { id: CHANNEL },
					message: { ts: messageId, thread_ts: THREAD_TS },
					actions: [{ action_id: button.id, value: button.value }],
				}),
			}).toString(),
			"application/x-www-form-urlencoded",
		);
	const planner = (webhook: PlannerWebhook) => {
		const body = JSON.stringify(webhook);
		const signature = createHmac("sha256", AGENT_WEBHOOK_SECRET)
			.update(body)
			.digest("hex");
		return app.request(
			"https://agent.example.com/webhooks/planner",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Planner-Signature": `sha256=${signature}`,
				},
				body,
			},
			env,
		);
	};
	const result = (envelope: WorkflowResultEnvelope) => {
		const body = JSON.stringify(envelope);
		return app.request(
			"https://agent.example.com/webhooks/results",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Authorization: `Bearer ${actionsToken(ACTIONS_KEY, {
						aud: "https://agent.example.com/webhooks/results",
						repository: envelope.repo,
						runId: envelope.run_id,
						claims: { repository_owner: "omni-stove" },
					})}`,
				},
				body,
			},
			env,
		);
	};
	let deliveries = 0;
	const gitHubEvent = (name: string, payload: unknown, delivery?: string) => {
		const body = JSON.stringify(payload);
		deliveries += 1;
		return app.request(
			"https://agent.example.com/webhooks/github",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-GitHub-Event": name,
					"X-GitHub-Delivery": delivery ?? `delivery-${deliveries}`,
					"X-Hub-Signature-256": sign(body, GITHUB_WEBHOOK_SECRET),
				},
				body,
			},
			env,
		);
	};
	// The App's own authentication and login lookups are covered by github/auth.test.ts and client.test.ts, and the
	// reads of the design decisions and the README each turn in a bound channel makes by conversation.test.ts.
	const gitHubOperations = () =>
		github.requests
			.filter(
				(request) =>
					request.path !== "/app" &&
					!request.path.endsWith("/installation") &&
					!request.path.startsWith("/app/installations/") &&
					!request.path.endsWith("/contents/docs/design-decisions.md") &&
					!request.path.endsWith("/contents/README.md"),
			)
			.map((request) => ({
				method: request.method,
				path: request.path,
				...(request.body === undefined ? {} : { body: request.body }),
			}));
	const request = () => {
		const run = databases.get(THREAD_ID);
		return run === undefined
			? null
			: new ThreadStore(run, undefined, () => "ja").latestRequest();
	};
	/** The statuses of D1's `runs`, oldest first. */
	const runStatuses = () =>
		sqlite
			.prepare("SELECT status FROM runs ORDER BY id")
			.all()
			.map((row) => row.status);
	/** A browser opening `url` on the Worker, with the cookies in `cookie`. */
	const browse = (url: string, cookie?: string) =>
		app.request(
			url,
			cookie === undefined ? {} : { headers: { Cookie: cookie } },
			env,
		);
	/** A browser posting `form` to `url` from a page of the Worker, as a button on it does. */
	const submit = (url: string, form: Record<string, string>) =>
		app.request(
			url,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					"Sec-Fetch-Site": "same-origin",
				},
				body: new URLSearchParams(form).toString(),
			},
			env,
		);
	/** The planner reading `url` from the planner API (the list or a download URL). */
	const plannerApi = (url: string) =>
		app.request(
			url,
			{ headers: { Authorization: `Bearer ${PLANNER_API_TOKEN}` } },
			env,
		);
	return {
		app,
		env,
		api,
		slack,
		github,
		sqlite,
		sources,
		browse,
		submit,
		plannerApi,
		slackRequest,
		mention,
		say,
		press,
		planner,
		result,
		gitHubEvent,
		gitHubOperations,
		request,
		runStatuses,
		previews,
		calendar,
		scheduled,
		searchTokens,
		/** The session of the thread {@link THREAD_ID}; throws until the thread has been reached. */
		session: () => {
			const session = sessions.get(THREAD_ID);
			if (session === undefined) {
				throw new Error(`${THREAD_ID} has not been reached yet`);
			}
			return session;
		},
		watchRuns: () => watchRuns,
	};
}

function sign(body: string, secret: string): string {
	return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

interface CardButton {
	id: string;
	label: string;
	value?: string;
}

function walk(node: unknown, visit: (node: Record<string, unknown>) => void) {
	if (typeof node !== "object" || node === null) {
		return;
	}
	const record = node as Record<string, unknown>;
	visit(record);
	if (Array.isArray(record.children)) {
		for (const child of record.children) {
			walk(child, visit);
		}
	}
}

function buttonLabelled(card: CardElement, label: string): CardButton {
	const found: CardButton[] = [];
	walk(card, (node) => {
		if (node.type === "button" && node.label === label) {
			found.push(node as unknown as CardButton);
		}
	});
	const [button] = found;
	if (button === undefined) {
		throw new Error(`no button ${label} on the card`);
	}
	return button;
}

function cardTexts(card: CardElement): string[] {
	const found: string[] = [];
	walk(card, (node) => {
		if (node.type === "text" && typeof node.content === "string") {
			found.push(node.content);
		}
	});
	return found;
}

/** The thread's text posts in order, as Markdown. */
function texts(outbound: readonly SlackOutbound[]): string[] {
	return outbound.flatMap((entry) => {
		if (entry.kind !== "post" || entry.threadId !== THREAD_ID) {
			return [];
		}
		const { message } = entry;
		if (typeof message === "string") {
			return [message];
		}
		return isCard(message) ? [] : [message.markdown];
	});
}

/** The question card as it now stands in the thread: the last post or edit of it. */
function currentCard(outbound: readonly SlackOutbound[]): {
	messageId: string;
	card: CardElement;
} {
	const posted = outbound.filter(
		(entry) =>
			entry.kind === "post" &&
			entry.threadId === THREAD_ID &&
			isCard(entry.message),
	);
	const last = posted.at(-1);
	if (last === undefined) {
		throw new Error("no card was posted to the thread");
	}
	const edits = outbound.filter(
		(entry) => entry.kind === "edit" && entry.messageId === last.messageId,
	);
	const shown = edits.at(-1) ?? last;
	return { messageId: last.messageId, card: shown.message as CardElement };
}

const plan: PlannerResult = {
	title: "通知設定を新しい画面にする",
	goal: "通知の設定を1つの画面にまとめる",
	done_when: "新しい画面で通知を設定できる",
	issues: [
		{
			key: "screen",
			label: "implementation",
			title: "新しい通知設定画面を作る",
			task: "新しい画面で通知を設定できる",
			check: "画面で設定を変えて保存し、開き直して残っていることを見る",
			files: [],
			blocked_by: [],
			existing_issue: null,
		},
		{
			key: "check",
			label: "manual",
			title: "本番で確かめる",
			task: "本番で通知が届く",
			check: "本番で設定を変えて通知を受け取る",
			files: [],
			blocked_by: ["screen"],
			existing_issue: null,
		},
	],
	questions: twoQuestions,
	decisions: [],
	constraints: [],
	investigation: { read_files: [], changed_files: [], notes: "" },
};

const withQuestions: PlannerWebhook = {
	repo: "acme/app",
	issue: 12,
	run_id: "1001",
	run_url: "https://github.com/omni-stove/.github/actions/runs/1001",
	status: "succeeded",
	result: plan,
	filed: null,
	truncated_references: [],
	error: "",
};

const filed: PlannerWebhook = {
	...withQuestions,
	run_id: "1002",
	run_url: "https://github.com/omni-stove/.github/actions/runs/1002",
	result: { ...plan, questions: [] },
	filed: {
		parent: { number: 12, url: PARENT_URL },
		issues: [
			{
				key: "screen",
				number: 13,
				url: "https://github.com/acme/app/issues/13",
			},
			{
				key: "check",
				number: 14,
				url: "https://github.com/acme/app/issues/14",
			},
		],
	},
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("Slack のスレッドから起票まで", () => {
	it("メンション → 親 Issue と planning → 質問つきの結果 → カード → ボタン → 回答と planning の付け直し → filed の結果 → 子 Issue の一覧", async () => {
		const t = setup([
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定の画面を作り直す",
				delegate_all: false,
			}),
			text(`計画しています: ${PARENT_URL}`),
			text("通知の設定を新しい1つの画面にまとめます。"),
			text("新しい通知設定画面を作り、本番で確かめます。"),
		]);

		const mentioned = await t.mention(ALICE, "通知設定の画面を作り直したい");
		expect(mentioned.status).toBe(200);
		await t.slack.settled();
		expect(t.slack.subscribed.has(THREAD_ID)).toBe(true);
		expect(t.gitHubOperations()).toEqual([
			{
				method: "POST",
				path: "/repos/acme/app/issues",
				body: {
					title: "通知設定の画面を作り直す",
					body: parentIssueBody("通知設定の画面を作り直したい", THREAD_URL),
					labels: ["planning"],
				},
			},
			{
				method: "POST",
				path: "/repos/acme/app/issues/12/assignees",
				body: { assignees: ["alice-gh"] },
			},
		]);
		const [firstCall] = t.api.requests;
		const said = firstCall?.messages[0]?.content;
		expect(said).toEqual(
			expect.stringContaining("通知設定の画面を作り直したい"),
		);
		expect(said).not.toEqual(expect.stringContaining(BOT_USER_ID));
		expect(texts(t.slack.outbound)).toEqual([`計画しています: ${PARENT_URL}`]);
		expect(t.request()).toMatchObject({ issueNumber: 12, status: "planning" });

		const asked = await t.planner(withQuestions);
		expect(asked.status).toBe(200);
		expect(await asked.json()).toEqual({ status: "delivered" });
		expect(texts(t.slack.outbound)).toHaveLength(2);
		expect(t.request()?.status).toBe("waiting");
		const posted = currentCard(t.slack.outbound);

		await t.press(
			MALLORY,
			posted.messageId,
			buttonLabelled(posted.card, "任せる"),
		);
		await t.slack.settled();
		expect(t.slack.outbound.at(-1)).toMatchObject({
			kind: "ephemeral",
			user: MALLORY,
		});
		expect(currentCard(t.slack.outbound).card).toBe(posted.card);

		await t.press(
			ALICE,
			posted.messageId,
			buttonLabelled(posted.card, "並べて残す"),
		);
		await t.slack.settled();
		const afterFirst = currentCard(t.slack.outbound).card;
		expect(cardTexts(afterFirst)).toContain(`✅ 並べて残す（<@${ALICE}>）`);
		expect(t.gitHubOperations()).toHaveLength(2);

		await t.press(
			ALICE,
			posted.messageId,
			buttonLabelled(afterFirst, "残りは全部任せる"),
		);
		await t.slack.settled();
		const replanned = t.gitHubOperations().slice(2);
		expect(replanned.map(({ method, path }) => `${method} ${path}`)).toEqual([
			"POST /repos/acme/app/issues/12/comments",
			"DELETE /repos/acme/app/issues/12/labels/planning",
			"POST /repos/acme/app/issues/12/labels",
		]);
		const comment = ((replanned[0]?.body ?? {}) as { body: string }).body;
		expect(comment.startsWith(ANSWERS_HEADING)).toBe(true);
		expect(comment).toContain("- 選んだもの: 並べて残す（`keep`）");
		expect(comment).toContain("- 選んだもの: Slack（`slack`）");
		expect(comment).toContain("- 回答者: alice-gh");
		expect(comment).toContain(
			"- agent に任せたか: 任せた（推奨案を選んだ扱い）",
		);
		expect(replanned[2]?.body).toEqual({ labels: ["planning"] });
		expect(cardTexts(currentCard(t.slack.outbound).card)).toContain(
			"回答を親 Issue に書き、計画し直し中…",
		);
		expect(t.request()?.status).toBe("planning");

		const done = await t.planner(filed);
		expect(done.status).toBe(200);
		const summary = texts(t.slack.outbound).at(-1);
		expect(summary).toContain(
			`[#12](${PARENT_URL}) **通知設定を新しい画面にする**\n新しい通知設定画面を作り、本番で確かめます。\n`,
		);
		expect(summary).not.toContain("完了条件");
		expect(summary).toContain(
			"• [#13](https://github.com/acme/app/issues/13) 新しい通知設定画面を作る",
		);
		expect(summary).toContain(
			"• [#14](https://github.com/acme/app/issues/14) 本番で確かめる",
		);
		expect(t.request()?.status).toBe("filed");
		expect(t.gitHubOperations()).toHaveLength(5);
		expect(t.api.requests).toHaveLength(4);
		expect(t.api.requests[3]?.messages[0]?.content).toEqual(
			expect.stringContaining("新しい画面で通知を設定できる"),
		);
		expect(
			t.sqlite
				.prepare(
					"SELECT thread_id, repo, issue_number, kind, detail FROM request_events ORDER BY id",
				)
				.all(),
		).toEqual([
			{
				thread_id: THREAD_ID,
				repo: "acme/app",
				issue_number: 12,
				kind: "question_asked",
				detail: '{"questions":2}',
			},
		]);
	});

	it("依頼で全部任されていれば、質問は推奨案で答えてすぐ計画し直す", async () => {
		const t = setup([
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定の画面を作り直す",
				delegate_all: true,
			}),
			text(`計画しています: ${PARENT_URL}`),
		]);
		await t.mention(ALICE, "通知設定の画面を作り直したい。判断は全部任せて");
		await t.slack.settled();

		const res = await t.planner(withQuestions);
		expect(res.status).toBe(200);
		expect(texts(t.slack.outbound).at(-1)).toContain(
			"任されたので推奨案で回答",
		);
		const { card, messageId } = currentCard(t.slack.outbound);
		// Every question is answered already, so the card gets no reminders.
		expect(t.session().rememberCard(t.request()?.id ?? 0, messageId)).toBe(
			null,
		);
		expect(cardTexts(card)).toEqual(
			expect.arrayContaining([
				`✅ 置き換える（<@${ALICE}>・agent に任せた）`,
				`✅ Slack（<@${ALICE}>・agent に任せた）`,
				"回答を親 Issue に書き、計画し直し中…",
			]),
		);
		const comment = t
			.gitHubOperations()
			.find((operation) => operation.path.endsWith("/comments"));
		expect(((comment?.body ?? {}) as { body: string }).body).toContain(
			"- 選んだもの: 置き換える（`replace`）",
		);
		expect(t.request()?.status).toBe("planning");
	});

	it("質問に言葉で答えると、記録した回答でカードを書き換える", async () => {
		const t = setup([
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定の画面を作り直す",
				delegate_all: false,
			}),
			text(`計画しています: ${PARENT_URL}`),
			text("通知の設定を新しい1つの画面にまとめます。"),
			toolUse("request", {
				operation: "answer",
				question_id: "screen",
				option_id: null,
				custom_text: "古い画面は1か月残してから消す",
			}),
			text("古い画面は1か月残してから消す、で進めます"),
		]);
		await t.mention(ALICE, "通知設定の画面を作り直したい");
		await t.slack.settled();
		await t.planner(withQuestions);
		const posted = currentCard(t.slack.outbound);

		await t.say(ALICE, "古い画面はひと月くらい残してから消してほしい");
		await t.slack.settled();
		expect(texts(t.slack.outbound).at(-1)).toBe(
			"「古い画面は1か月残してから消す」と記録しました（残りの質問 1 件）",
		);
		const redrawn = currentCard(t.slack.outbound);
		expect(redrawn.messageId).toBe(posted.messageId);
		expect(cardTexts(redrawn.card)).toContain(
			`✅ 古い画面は1か月残してから消す（<@${ALICE}>）`,
		);
		expect(t.request()?.status).toBe("waiting");
	});

	it("planner の結果がこのスレッドの依頼に無い Issue のものなら、何も投稿しない", async () => {
		const t = setup([
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "x",
				delegate_all: false,
			}),
			text("計画しています"),
		]);
		await t.mention(ALICE, "通知設定の画面を作り直したい");
		await t.slack.settled();
		const before = t.slack.outbound.length;

		const res = await t.planner({ ...withQuestions, issue: 99 });
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(t.slack.outbound).toHaveLength(before);
	});

	it("planner の質問の推奨案が選択肢に無ければ、理由を出してカードは出さない", async () => {
		const t = setup([
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "x",
				delegate_all: false,
			}),
			text("計画しています"),
		]);
		await t.mention(ALICE, "通知設定の画面を作り直したい");
		await t.slack.settled();

		const [question] = twoQuestions;
		const res = await t.planner({
			...withQuestions,
			result: { ...plan, questions: [{ ...question, recommended: "nope" }] },
		});
		expect(res.status).toBe(200);
		expect(texts(t.slack.outbound).at(-1)).toContain(
			"planner の質問を受け取れず",
		);
		expect(t.slack.outbound.some((entry) => isCard(entry.message))).toBe(false);
		expect(t.request()?.status).toBe("planning");
	});

	it("planner が失敗したら理由をスレッドに出し、依頼は planning のままにする", async () => {
		const t = setup([
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "x",
				delegate_all: false,
			}),
			text("計画しています"),
		]);
		await t.mention(ALICE, "通知設定の画面を作り直したい");
		await t.slack.settled();

		await t.planner({
			...withQuestions,
			status: "failed",
			result: null,
			error: "timeout",
		});
		expect(texts(t.slack.outbound).at(-1)).toContain(
			"の計画を立てられず（timeout）",
		);
		expect(t.request()?.status).toBe("planning");
	});
});

/** Parent #12 filed as children #13 and #15 (#15 waits for #13) and the manual #14. */
const twoChildren: PlannerWebhook = {
	...filed,
	run_id: "1003",
	run_url: "https://github.com/omni-stove/.github/actions/runs/1003",
	result: {
		...plan,
		questions: [],
		issues: [
			plan.issues[0],
			{
				key: "api",
				label: "implementation",
				title: "通知設定の API を作る",
				task: "API で通知設定を読み書きできる",
				check: "API で設定を変えて読み直す",
				files: [],
				blocked_by: ["screen"],
				existing_issue: null,
			},
			...plan.issues.filter((issue) => issue.label === "manual"),
		],
	},
	filed: {
		parent: { number: 12, url: PARENT_URL },
		issues: [13, 15, 14].map((number) => ({
			key: number === 13 ? "screen" : number === 15 ? "api" : "check",
			number,
			url: `https://github.com/acme/app/issues/${number}`,
		})),
	},
};

const REPOSITORY = { full_name: "acme/app" };

/** `issues.labeled` of `issue` with `label`, added by the agent App. */
function labeled(issue: number, label = "implementation") {
	return {
		action: "labeled",
		issue: { number: issue, state_reason: null },
		label: { name: label },
		sender: { login: APP_BOT_LOGIN, type: "Bot" },
		repository: REPOSITORY,
	};
}

/** `workflow_run` of issue-worker run `runId` on `issue`, started by `implementation`. */
function workflowRun(
	action: "requested" | "completed",
	issue: number,
	runId: number,
	conclusion: string | null = action === "completed" ? "success" : null,
) {
	return {
		action,
		workflow_run: {
			id: runId,
			name: "issue-worker",
			display_title: `issue-worker #${issue} implementation`,
			run_attempt: 1,
			event: "issues",
			head_repository: REPOSITORY,
			status: action === "completed" ? "completed" : "queued",
			conclusion,
			html_url: `https://github.com/acme/app/actions/runs/${runId}`,
		},
		repository: REPOSITORY,
		sender: { login: APP_BOT_LOGIN, type: "Bot" },
	};
}

/** `issues.closed` of `issue` as completed. */
function closed(issue: number) {
	return {
		action: "closed",
		issue: { number: issue, state_reason: "completed" },
		repository: REPOSITORY,
		sender: { login: "alice-gh", type: "User" },
	};
}

/** `pull_request.closed` of pull request `pr`, merged. */
function merged(pr: number) {
	return {
		action: "closed",
		pull_request: {
			number: pr,
			merged: true,
			html_url: `https://github.com/acme/app/pull/${pr}`,
		},
		repository: REPOSITORY,
		sender: { login: "alice-gh", type: "User" },
	};
}

/** The post-json envelope of issue-worker run `runId` on `issue`, started by `implementation`. */
function workerResult(
	issue: number,
	runId: number,
	options: {
		jobResult?: WorkflowResultEnvelope["job_result"];
		result?: Partial<IssueWorkerResult>;
	} = {},
): WorkflowResultEnvelope {
	return {
		kind: "issue-worker",
		repo: "acme/app",
		run_id: String(runId),
		run_url: `https://github.com/acme/app/actions/runs/${runId}`,
		job_result: options.jobResult ?? "success",
		result: {
			mode: "implementation",
			issue,
			label: "implementation",
			...options.result,
		},
	};
}

/** Sets up a thread whose request was filed as {@link twoChildren}, with every issue open on the fake GitHub. */
async function filedThread() {
	const t = setup([
		toolUse("request", {
			operation: "open",
			request: "通知設定の画面を作り直したい",
			title: "通知設定の画面を作り直す",
			delegate_all: false,
		}),
		text(`計画しています: ${PARENT_URL}`),
	]);
	for (const issue of [12, 13, 14, 15]) {
		t.github.issues.set(`acme/app#${issue}`, {
			state: "open",
			state_reason: null,
			labels: [],
		});
	}
	await t.mention(ALICE, "通知設定の画面を作り直したい");
	await t.slack.settled();
	const res = await t.planner(twoChildren);
	expect(await res.json()).toEqual({ status: "delivered" });
	expect(t.request()?.status).toBe("filed");
	/** Closes `issue` on the fake GitHub, as merging its PR does. */
	const close = (issue: number) => {
		const held = t.github.issues.get(`acme/app#${issue}`);
		if (held !== undefined) {
			held.state = "closed";
			held.state_reason = "completed";
		}
	};
	return { ...t, close, posted: texts(t.slack.outbound).length };
}

/** The `tool_result` the Messages API was last sent. */
function lastToolResult(
	requests: readonly Anthropic.Messages.MessageCreateParamsNonStreaming[],
): Anthropic.Messages.ToolResultBlockParam | undefined {
	const content = requests.at(-1)?.messages.at(-1)?.content;
	if (!Array.isArray(content)) {
		return undefined;
	}
	const found = content.find((block) => block.type === "tool_result");
	return found as Anthropic.Messages.ToolResultBlockParam | undefined;
}

/** The GitHub calls made so far, as `METHOD path`. */
function operationLines(t: ReturnType<typeof setup>): string[] {
	return t.gitHubOperations().map((call) => `${call.method} ${call.path}`);
}

/** What the planner reads of parent issue #12 through the planner API: each material with its original. */
async function plannedMaterials(t: ReturnType<typeof setup>) {
	const listed = await t.plannerApi(
		`${ORIGIN}/api/planner/references?repo=acme/app&issue=12`,
	);
	expect(listed.status).toBe(200);
	const { references } = (await listed.json()) as {
		references: {
			title: string;
			url: string;
			content_type: string;
			download_url: string;
		}[];
	};
	return Promise.all(
		references.map(async (reference) => {
			const original = await t.plannerApi(reference.download_url);
			expect(original.status).toBe(200);
			return {
				title: reference.title,
				url: reference.url,
				content_type: reference.content_type,
				body: await original.text(),
			};
		}),
	);
}

describe("会話のトークン使用量", () => {
	const usageRows = (t: ReturnType<typeof setup>) =>
		t.sqlite
			.prepare(
				"SELECT source, thread_id, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, run_id FROM llm_usage ORDER BY id",
			)
			.all();

	it("起票したターンは、モデルごとの合計を親 Issue とコストつきで llm_usage に記録する", async () => {
		const t = setup([
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "通知設定の画面を作り直す",
				delegate_all: false,
			}),
			text(`計画しています: ${PARENT_URL}`),
		]);
		await t.mention(ALICE, "通知設定の画面を作り直したい");
		await t.slack.settled();

		expect(usageRows(t)).toEqual([
			{
				source: "conversation",
				thread_id: THREAD_ID,
				repo: "acme/app",
				issue_number: 12,
				model: DEFAULT_CONVERSATION_MODEL,
				input_tokens: 2,
				output_tokens: 2,
				cache_read_tokens: 0,
				cache_write_tokens: 0,
				cost_usd: estimateCostUsd({
					model: DEFAULT_CONVERSATION_MODEL,
					inputTokens: 2,
					outputTokens: 2,
					cacheReadTokens: 0,
					cacheWriteTokens: 0,
				}),
				run_id: null,
			},
		]);
		expect(usageRows(t)[0]?.cost_usd).toBeGreaterThan(0);
	});

	it("依頼の無いスレッドのターンは、チャンネルの repo だけを付けて記録する", async () => {
		const t = setup([text("何をしましょうか")]);
		await t.mention(ALICE, "こんにちは");
		await t.slack.settled();

		expect(usageRows(t)).toMatchObject([
			{
				source: "conversation",
				thread_id: THREAD_ID,
				repo: "acme/app",
				issue_number: null,
				input_tokens: 1,
				output_tokens: 1,
			},
		]);
	});

	it("記録に失敗しても返信は投稿する", async () => {
		const t = setup([text("何をしましょうか")]);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		t.sqlite.exec("DROP TABLE llm_usage");
		await t.mention(ALICE, "こんにちは");
		await t.slack.settled();

		expect(texts(t.slack.outbound)).toEqual(["何をしましょうか"]);
		expect(errors).toHaveBeenCalledWith(
			expect.stringContaining("failed to record LLM usage conversation"),
			expect.anything(),
		);
	});
});

describe("Notion と Google の資料から起票まで", () => {
	const NOT_LINKED =
		"Google の資料を読むには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください";
	const NOT_SHARED =
		"Notion の integration にこのページが共有されていません。ページの「接続」に agent を追加してください";
	const SENT_PRIVATELY = "リンクをあなたにだけ送りました";
	const START_PATH = "/oauth/google/start";

	it("@agent をつけた投稿の action_token を覚え、同じ人のメンションなしの返信でも Slack を検索する", async () => {
		const t = setup([
			toolUse("search_messages", { query: "店" }),
			text("見つかりませんでした"),
			toolUse("search_messages", { query: "店" }),
			text("やはり見つかりませんでした"),
		]);

		await t.mention(ALICE, "Slackで店探したか教えて", {
			action_token: "action-1",
		});
		await t.slack.settled();
		await t.say(ALICE, "もう一度");
		await t.slack.settled();

		expect(t.searchTokens).toEqual(["action-1", "action-1"]);
		expect(texts(t.slack.outbound)).toEqual([
			"見つかりませんでした",
			"やはり見つかりませんでした",
		]);
	});

	it("Google のリンク付きの依頼は、連携前は理由を返し、本人にだけ届いたリンクで連携すると親 Issue に原文が付いて planner が読める", async () => {
		const proposed = {
			operation: "open",
			request: "通知設定の画面を作り直したい",
			title: "返金の期限を直す",
			delegate_all: false,
			reference_urls: [GOOGLE_DOC_URL],
		};
		const t = setup([
			toolUse("request", proposed),
			text(NOT_LINKED),
			toolUse("google_account", { operation: "connect" }),
			text(SENT_PRIVATELY),
			toolUse("request", proposed),
			text(`計画しています: ${PARENT_URL}\n判断材料: Google Docs: 決済の仕様`),
		]);

		await t.mention(ALICE, `返金の期限を直して ${GOOGLE_DOC_URL}`);
		await t.slack.settled();
		expect(lastToolResult(t.api.requests)).toMatchObject({
			is_error: true,
			content: conversationWords("ja").postedToolError(NOT_LINKED),
		});
		expect(texts(t.slack.outbound)).toEqual([NOT_LINKED]);
		expect(t.gitHubOperations()).toEqual([]);
		expect(t.request()).toBe(null);

		await t.say(ALICE, "Google と連携して");
		await t.slack.settled();
		const shown = t.slack.outbound.filter(
			(entry) => entry.kind === "ephemeral",
		);
		expect(shown).toMatchObject([{ threadId: THREAD_ID, user: ALICE }]);
		const shownText =
			((shown[0] ?? {}) as { message?: { markdown?: string } }).message
				?.markdown ?? "";
		const link = /https:\/\/\S+/.exec(shownText)?.[0] ?? "";
		expect(link.startsWith(`${ORIGIN}${START_PATH}?state=`)).toBe(true);
		expect(texts(t.slack.outbound).at(-1)).toBe(SENT_PRIVATELY);
		const inThread = t.slack.outbound.filter(
			(entry) => entry.kind !== "ephemeral",
		);
		expect(JSON.stringify(inThread)).not.toContain(START_PATH);
		expect(JSON.stringify(t.api.requests)).not.toContain(START_PATH);

		const confirm = await t.browse(link);
		expect(confirm.status).toBe(200);
		const started = await t.submit(`${ORIGIN}${START_PATH}`, {
			state: new URL(link).searchParams.get("state") ?? "",
		});
		expect(started.status).toBe(303);
		const consent = new URL(started.headers.get("Location") ?? "");
		const cookie = started.headers.get("Set-Cookie") ?? "";
		const verifier = /google_oauth_verifier=([^;]+)/.exec(cookie)?.[1] ?? "";
		const callback = new URL("/oauth/google/callback", ORIGIN);
		callback.search = new URLSearchParams({
			state: consent.searchParams.get("state") ?? "",
			code: GOOGLE_CODE,
		}).toString();
		const linked = await t.browse(
			callback.href,
			`google_oauth_verifier=${verifier}`,
		);
		expect(linked.status).toBe(200);
		expect(await linked.text()).toContain("連携しました");
		const stored = t.sqlite.prepare("SELECT * FROM google_links").all();
		expect(stored).toMatchObject([
			{ user_id: ALICE, google_email: "alice@example.com" },
		]);
		expect(String(stored[0]?.refresh_token)).not.toContain(
			GOOGLE_REFRESH_TOKEN,
		);

		await t.say(ALICE, "連携したので、さっきの依頼をお願い");
		await t.slack.settled();
		expect(operationLines(t)).toEqual([
			"POST /repos/acme/app/issues",
			"POST /repos/acme/app/issues/12/labels",
			"POST /repos/acme/app/issues/12/assignees",
		]);
		expect(t.request()).toMatchObject({ issueNumber: 12, status: "planning" });
		const toolResult = lastToolResult(t.api.requests);
		expect(JSON.parse(String(toolResult?.content))).toMatchObject({
			references: ["Google Docs: 決済の仕様"],
		});
		expect(await plannedMaterials(t)).toEqual([
			{
				title: "Google Docs: 決済の仕様",
				url: GOOGLE_DOC_URL,
				content_type: "text/markdown",
				body: GOOGLE_DOC_MARKDOWN,
			},
		]);
	});

	it("Notion のリンク付きの依頼は、integration に共有されていなければ理由を返し、共有後は親 Issue に原文が付いて planner が読める", async () => {
		const proposed = {
			operation: "open",
			request: "通知設定の画面を作り直したい",
			title: "通知の回数を仕様に合わせる",
			delegate_all: false,
			reference_urls: [NOTION_URL],
		};
		const t = setup([
			toolUse("request", proposed),
			text(NOT_SHARED),
			toolUse("request", proposed),
			text(`計画しています: ${PARENT_URL}\n判断材料: Notion: 通知の仕様`),
		]);

		await t.mention(ALICE, `通知の回数を合わせて ${NOTION_URL}`);
		await t.slack.settled();
		expect(lastToolResult(t.api.requests)).toMatchObject({
			is_error: true,
			content: conversationWords("ja").postedToolError(NOT_SHARED),
		});
		expect(t.gitHubOperations()).toEqual([]);
		expect(t.request()).toBe(null);

		t.sources.notion.shared = true;
		await t.say(ALICE, "共有したので、もう一度お願い");
		await t.slack.settled();
		expect(operationLines(t)).toEqual([
			"POST /repos/acme/app/issues",
			"POST /repos/acme/app/issues/12/labels",
			"POST /repos/acme/app/issues/12/assignees",
		]);
		expect(t.request()).toMatchObject({ issueNumber: 12, status: "planning" });
		const [material, ...rest] = await plannedMaterials(t);
		expect(rest).toEqual([]);
		expect(material).toMatchObject({
			title: "Notion: 通知の仕様",
			url: NOTION_URL,
			content_type: "application/json",
		});
		expect(JSON.parse(material?.body ?? "null")).toMatchObject({
			page: { id: NOTION_PAGE_UUID },
			blocks: [{ id: "block-1" }],
			truncated: false,
		});
	});
});

describe("スレッドから Notion と Google に作る", () => {
	const minutes = "# 決まったこと\n\n- 画面は alice が作る";

	it("Notion の親ページのリンク付きで頼むと、integration に共有されていなければ理由を返し、共有後はその下にページを作ってリンクを返す", async () => {
		const NOT_SHARED =
			"Notion の integration に親のページかデータベースが共有されていません。親の「接続」に agent を追加してください";
		const CREATED = `Notion にページを作りました: 議事録\n${NEW_NOTION_PAGE_URL}`;
		const input = {
			operation: "create",
			parent_url: NOTION_URL,
			title: "議事録",
			markdown: minutes,
		};
		const t = setup([
			toolUse("notion_page", input),
			text(NOT_SHARED),
			toolUse("notion_page", input),
			text(CREATED),
		]);

		await t.mention(
			ALICE,
			`${NOTION_URL} の下に議事録のページを作って。決まったこと: 画面は alice が作る`,
		);
		await t.slack.settled();
		expect(lastToolResult(t.api.requests)).toMatchObject({
			is_error: true,
			content: conversationWords("ja").postedToolError(NOT_SHARED),
		});
		expect(texts(t.slack.outbound)).toEqual([NOT_SHARED]);
		expect(t.sources.created.notion).toEqual([]);

		t.sources.notion.shared = true;
		await t.say(ALICE, "共有したので、もう一度お願い");
		await t.slack.settled();
		expect(t.sources.created.notion).toMatchObject([
			{
				parent: { page_id: NOTION_PAGE_UUID },
				properties: {
					title: { title: [{ text: { content: "議事録" } }] },
				},
				children: [
					{
						type: "paragraph",
						paragraph: {
							rich_text: [
								{
									text: {
										content: expect.stringMatching(
											/^agent が作成 · 依頼: \S.* · $/,
										),
									},
									annotations: { italic: true },
								},
								{
									text: {
										content: "元スレッド",
										link: {
											url: expect.stringMatching(
												/^https:\/\/slack\.com\/archives\/[^/]+\/p\d+$/,
											),
										},
									},
									annotations: { italic: true },
								},
							],
						},
					},
					{
						type: "heading_1",
						heading_1: { rich_text: [{ text: { content: "決まったこと" } }] },
					},
					{
						type: "bulleted_list_item",
						bulleted_list_item: {
							rich_text: [{ text: { content: "画面は alice が作る" } }],
						},
					},
				],
			},
		]);
		const result = JSON.parse(String(lastToolResult(t.api.requests)?.content));
		expect(result).toEqual({
			reply: CREATED,
			title: "議事録",
			url: NEW_NOTION_PAGE_URL,
		});
		expect(texts(t.slack.outbound).at(-1)).toBe(CREATED);
		expect(t.gitHubOperations()).toEqual([]);
		expect(t.request()).toBe(null);
	});

	it("Google ドキュメントを頼むと、連携前は理由を返し、連携後は本人のドライブに作って組織に共有し、リンクを返す", async () => {
		const NOT_LINKED =
			"Google にファイルを作るには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください";
		const CREATED = `Google ドキュメントを作りました（あなたのドライブにあり、example.com の人はリンクから閲覧できます）: 議事録\n${NEW_GOOGLE_DOC_URL}`;
		const input = {
			operation: "create_doc",
			title: "議事録",
			markdown: minutes,
		};
		const t = setup([
			toolUse("google_file", input),
			text(NOT_LINKED),
			toolUse("google_file", input),
			text(CREATED),
		]);

		await t.mention(
			ALICE,
			"決まったことを議事録の Google ドキュメントにして。画面は alice が作る",
		);
		await t.slack.settled();
		expect(lastToolResult(t.api.requests)).toMatchObject({
			is_error: true,
			content: conversationWords("ja").postedToolError(NOT_LINKED),
		});
		expect(texts(t.slack.outbound)).toEqual([NOT_LINKED]);
		expect(t.sources.created.google).toEqual([]);

		// The OAuth round trip itself is covered by the materials test above; here alice links directly.
		const credentials = await googleCredentialsFor(t.env, {
			fetch: t.sources.fetch,
			locale: () => "ja",
		});
		await credentials?.save({
			user: { platform: "slack", userId: ALICE },
			googleEmail: "alice@example.com",
			refreshToken: GOOGLE_REFRESH_TOKEN,
			scopes: [
				"openid",
				"https://www.googleapis.com/auth/userinfo.email",
				"https://www.googleapis.com/auth/drive.readonly",
				"https://www.googleapis.com/auth/spreadsheets.readonly",
				"https://www.googleapis.com/auth/drive.file",
			].join(" "),
		});

		await t.say(ALICE, "連携したので、もう一度お願い");
		await t.slack.settled();
		const retried = t.api.requests.find((request) =>
			JSON.stringify(request.messages[0]?.content).includes(
				"連携したので、もう一度お願い",
			),
		);
		const turnText = String(retried?.messages[0]?.content);
		expect(turnText).toContain(
			`<history>\n<post user="slack:${ALICE}">\n決まったことを議事録の Google ドキュメントにして。画面は alice が作る\n</post>\n<reply>\n${NOT_LINKED}\n</reply>\n</history>`,
		);
		const [upload, ...rest] = t.sources.created.google;
		expect(rest).toEqual([]);
		expect(upload?.contentType).toMatch(/^multipart\/related; boundary=/);
		expect(upload?.body).toContain(
			JSON.stringify({
				name: "議事録",
				mimeType: "application/vnd.google-apps.document",
			}),
		);
		expect(upload?.body).toMatch(
			/<body><p><i>agent が作成 · 依頼: [^<]+ · <a href="https:\/\/slack\.com\/archives\/[^/"]+\/p\d+">元スレッド<\/a><\/i><\/p><h1>決まったこと<\/h1><ul><li>画面は alice が作る<\/li><\/ul>/,
		);
		expect(t.sources.created.permissions).toEqual([
			{
				type: "domain",
				role: "reader",
				domain: "example.com",
				allowFileDiscovery: false,
			},
		]);
		const result = JSON.parse(String(lastToolResult(t.api.requests)?.content));
		expect(result).toEqual({
			reply: CREATED,
			title: "議事録",
			url: NEW_GOOGLE_DOC_URL,
		});
		expect(texts(t.slack.outbound).at(-1)).toBe(CREATED);
		expect(t.gitHubOperations()).toEqual([]);
	});
});

describe("起票から完了の受け渡しまで", () => {
	it("ラベル → workflow_run → result → merge → 子のクローズ → 最後の子のクローズで manual の受け渡し → 完了にする", async () => {
		const t = await filedThread();
		const status = async (res: Response | Promise<Response>) =>
			((await (await res).json()) as { status: string }).status;

		expect(await status(t.gitHubEvent("issues", labeled(13)))).toBe("recorded");
		expect(t.runStatuses()).toEqual(["expected"]);
		expect(t.watchRuns()).toBeGreaterThan(0);
		expect(
			await status(
				t.gitHubEvent("workflow_run", workflowRun("requested", 13, 501)),
			),
		).toBe("recorded");
		expect(
			await status(t.result(workerResult(13, 501, { result: { pr: 21 } }))),
		).toBe("delivered");
		await t.gitHubEvent("workflow_run", workflowRun("completed", 13, 501));
		t.github.pulls.set("acme/app#21", { closingIssues: ["acme/app#13"] });
		expect(await status(t.gitHubEvent("pull_request", merged(21)))).toBe(
			"delivered",
		);
		t.close(13);
		await t.gitHubEvent("issues", closed(13));

		// unblock labels #15 once #13 is closed, which tells nothing; its result arrives before its workflow_run.
		await t.gitHubEvent("issues", labeled(15));
		await t.result(workerResult(15, 502, { result: { pr: 22 } }));
		await t.gitHubEvent("workflow_run", workflowRun("requested", 15, 502));
		await t.gitHubEvent("workflow_run", workflowRun("completed", 15, 502));
		t.github.pulls.set("acme/app#22", { closingIssues: ["acme/app#15"] });
		await t.gitHubEvent("pull_request", merged(22));

		expect(texts(t.slack.outbound).slice(t.posted)).toEqual([
			`<@U0ALICE> ${pullRequestMessage("acme/app", 13, 21, "ja")}`,
			`<@U0ALICE> ${mergedMessage("acme/app", 13, 21, "ja")}`,
			`<@U0ALICE> ${pullRequestMessage("acme/app", 15, 22, "ja")}`,
			`<@U0ALICE> ${mergedMessage("acme/app", 15, 22, "ja")}`,
		]);
		expect(texts(t.slack.outbound).at(-4)).toContain(
			"https://github.com/acme/app/pull/21",
		);
		expect(t.runStatuses()).toEqual(["finished", "finished"]);

		t.close(15);
		await t.gitHubEvent("issues", closed(15), "close-15");
		const handover = currentCard(t.slack.outbound);
		expect(cardTexts(handover.card).join("\n")).toContain(
			"<https://github.com/acme/app/issues/14|#14>",
		);
		await t.gitHubEvent("issues", closed(15), "close-15");
		expect(currentCard(t.slack.outbound).messageId).toBe(handover.messageId);

		await t.press(
			MALLORY,
			handover.messageId,
			buttonLabelled(handover.card, "完了にする"),
		);
		await t.slack.settled();
		expect(t.slack.outbound.at(-1)).toMatchObject({
			kind: "ephemeral",
			user: MALLORY,
		});
		expect(t.github.issues.get("acme/app#14")?.state).toBe("open");

		await t.press(
			ALICE,
			handover.messageId,
			buttonLabelled(handover.card, "完了にする"),
		);
		await t.slack.settled();
		expect(cardTexts(currentCard(t.slack.outbound).card).join("\n")).toContain(
			`を閉じた（<@${ALICE}>）`,
		);
		expect(t.github.issues.get("acme/app#14")?.state).toBe("closed");
		expect(t.github.issues.get("acme/app#12")?.state).toBe("closed");
	});

	it("result の preview_paths と preview の deployment_status から、PR の Issue のスレッドに preview を1度だけ出す", async () => {
		const t = await filedThread();
		const sha = "d".repeat(40);
		t.github.pulls.set("acme/app#21", {
			closingIssues: ["acme/app#13"],
			headSha: sha,
		});
		await t.result(
			workerResult(13, 501, {
				result: { pr: 21, preview_paths: ["/settings/notifications"] },
			}),
		);
		const deployed = {
			action: "created",
			deployment_status: {
				state: "success",
				environment: "Preview",
				environment_url: "https://pr-21.app.example.com",
			},
			deployment: { sha, environment: "Preview" },
			repository: REPOSITORY,
		};
		const res = await t.gitHubEvent("deployment_status", deployed);
		expect(await res.json()).toEqual({ status: "delivered" });
		await t.gitHubEvent("deployment_status", deployed, "redelivered");

		expect(t.previews).toEqual([
			{
				target: {
					repo: "acme/app",
					prNumber: 21,
					sha,
					environmentUrl: "https://pr-21.app.example.com/",
					paths: ["/settings/notifications"],
				},
				prUrl: "https://github.com/acme/app/pull/21",
			},
		]);
		expect(texts(t.slack.outbound).at(-1)).toBe(
			"preview https://pr-21.app.example.com/ /settings/notifications",
		);
	});

	it.each([
		["workflow_run.completed が先", ["completed", "result"]],
		["result が先", ["result", "completed"]],
	] as const)("run の失敗は、%sに届いても1度だけ知らせる", async (_, order) => {
		const t = await filedThread();
		await t.gitHubEvent("issues", labeled(13));
		await t.gitHubEvent("workflow_run", workflowRun("requested", 13, 501));
		for (const next of order) {
			const res =
				next === "completed"
					? await t.gitHubEvent(
							"workflow_run",
							workflowRun("completed", 13, 501, "failure"),
						)
					: await t.result(workerResult(13, 501, { jobResult: "failure" }));
			expect(res.status).toBe(200);
		}
		const told = texts(t.slack.outbound).slice(t.posted);
		expect(told).toHaveLength(1);
		expect(told[0]).toContain("の実装が停止（step が失敗）");
		expect(told[0]).toContain("https://github.com/acme/app/actions/runs/501");
		expect(t.runStatuses()).toEqual(["finished"]);
	});

	it("needs_decision のカードを出し、リマインダーはカードを指し、押すと PR に書いてラベルを付け直す", async () => {
		const t = await filedThread();
		await t.gitHubEvent("issues", labeled(13));
		const res = await t.result(
			workerResult(13, 501, {
				result: {
					pr: 21,
					needs_decision: {
						reason: "既存の画面をどうするか",
						options: [
							{
								id: "replace",
								label: "置き換える",
								description: "古い画面は消す",
							},
							{
								id: "keep",
								label: "並べて残す",
								description: "設定から隠す",
							},
						],
						recommended: "replace",
					},
				},
			}),
		);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(texts(t.slack.outbound).slice(t.posted)).toEqual([]);
		const posted = currentCard(t.slack.outbound);
		expect(cardTexts(posted.card)).toContain("🤔 既存の画面をどうするか");

		const button = buttonLabelled(posted.card, "置き換える（推奨）");
		const { decision } = JSON.parse(button.value ?? "{}") as {
			decision: number;
		};
		const session = t.session();
		const target = { kind: "decision", decisionId: decision } as const;
		const reminders: string[] = [];
		const remind = () =>
			session.remind(target, async (markdown) => {
				reminders.push(markdown);
			});
		expect(await remind()).toMatchObject({ kind: "sent" });
		expect(reminders[0]).toContain(`<@${ALICE}>`);
		expect(reminders[0]).toContain(
			`https://slack.com/archives/${CHANNEL}/p${posted.messageId.replace(".", "")}`,
		);

		const before = t.gitHubOperations().length;
		await t.press(ALICE, posted.messageId, button);
		await t.slack.settled();
		expect(
			t
				.gitHubOperations()
				.slice(before)
				.map(({ method, path }) => `${method} ${path}`),
		).toEqual([
			"POST /repos/acme/app/issues/21/comments",
			"DELETE /repos/acme/app/issues/13/labels/implementation",
			"POST /repos/acme/app/issues/13/labels",
		]);
		expect(t.gitHubOperations().at(-1)?.body).toEqual({
			labels: ["implementation"],
		});
		const decided = cardTexts(currentCard(t.slack.outbound).card);
		expect(decided).toContain(`✅ 置き換える（<@${ALICE}>）`);
		expect(decided).toContain("worker を再開");
		expect(await remind()).toEqual({ kind: "skipped", reason: "answered" });
	});

	it("依頼者が不在なら判断のリマインダーを戻る日に1度だけ延ばし、その次は引き継ぎの提案を付けて送る", async () => {
		const t = await filedThread();
		await t.gitHubEvent("issues", labeled(13));
		await t.result(
			workerResult(13, 501, {
				result: {
					pr: 21,
					needs_decision: {
						reason: "既存の画面をどうするか",
						options: [
							{ id: "replace", label: "置き換える", description: "" },
							{ id: "keep", label: "並べて残す", description: "" },
						],
					},
				},
			}),
		);
		const button = buttonLabelled(
			currentCard(t.slack.outbound).card,
			"置き換える",
		);
		const { decision } = JSON.parse(button.value ?? "{}") as {
			decision: number;
		};
		const day = 24 * 60 * 60 * 1000;
		t.calendar.busy = [{ start: Date.now() - day, end: Date.now() + 30 * day }];
		const session = t.session();
		const target = { kind: "decision", decisionId: decision } as const;
		const reminders: string[] = [];
		const remind = () =>
			session.remind(target, async (markdown) => {
				reminders.push(markdown);
			});

		const deferred = await remind();
		expect(deferred.kind).toBe("deferred");
		expect(t.scheduled.at(-1)?.target).toMatchObject(target);
		expect(reminders).toEqual([]);

		expect(await remind()).toMatchObject({ kind: "sent" });
		expect(reminders[0]).toContain(`<@${ALICE}>`);
		expect(reminders[0]).toContain("引き継ぐなら『@誰々 に引き継いで』");
	});

	it("worker が何も変更しなかったコメントでカードを出し、「Issue を閉じる」で Issue に書いて閉じる", async () => {
		const t = await filedThread();
		await t.gitHubEvent("issues", labeled(13));
		const issue = t.github.issues.get("acme/app#13");
		if (issue === undefined) {
			throw new Error("#13 was not filed");
		}
		issue.labels = ["implementation"];
		const res = await t.gitHubEvent("issue_comment", {
			action: "created",
			issue: { number: 13 },
			comment: {
				id: 900,
				html_url: "https://github.com/acme/app/issues/13#issuecomment-900",
				body: "エージェントはコードを変更せずに終了したため、PR は作成していない。\n\n> 通知設定は既に1画面にまとまっている\n\n実行ログ: https://github.com/acme/app/actions/runs/501",
				user: { login: APP_BOT_LOGIN, type: "Bot" },
			},
			repository: REPOSITORY,
			sender: { login: APP_BOT_LOGIN, type: "Bot" },
		});
		expect(await res.json()).toEqual({ status: "delivered" });
		await t.slack.settled();
		const posted = currentCard(t.slack.outbound);
		expect(cardTexts(posted.card).join("\n")).toContain(
			"worker の説明: 通知設定は既に1画面にまとまっている",
		);

		const before = t.gitHubOperations().length;
		await t.press(
			ALICE,
			posted.messageId,
			buttonLabelled(posted.card, "Issue を閉じる"),
		);
		await t.slack.settled();
		expect(
			t
				.gitHubOperations()
				.slice(before)
				.map(({ method, path }) => `${method} ${path}`),
		).toEqual([
			"POST /repos/acme/app/issues/13/comments",
			"PATCH /repos/acme/app/issues/13",
		]);
		expect(t.github.issues.get("acme/app#13")?.state).toBe("closed");
		expect(cardTexts(currentCard(t.slack.outbound).card)).toContain(
			"Issue #13 を閉じた",
		);
	});

	it("質問カードを覚えると、回答待ちの間だけリマインダーの対象を返す", async () => {
		const t = setup([
			toolUse("request", {
				operation: "open",
				request: "通知設定の画面を作り直したい",
				title: "x",
				delegate_all: false,
			}),
			text("計画しています"),
		]);
		await t.mention(ALICE, "通知設定の画面を作り直したい");
		await t.slack.settled();
		await t.planner(withQuestions);
		const posted = currentCard(t.slack.outbound);
		const request = t.request();
		expect(request?.status).toBe("waiting");
		const requestId = request?.id ?? 0;
		expect(t.session().rememberCard(requestId, posted.messageId)).toEqual({
			kind: "questions",
			requestId,
			cardMessageId: posted.messageId,
		});
	});
});

describe("Slack の受け口", () => {
	it("署名付きの url_verification には challenge を返す", async () => {
		const t = setup([]);
		const res = await t.slackRequest(
			JSON.stringify({ type: "url_verification", challenge: "abc123" }),
			"application/json",
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ challenge: "abc123" });
	});

	it.each([
		["鍵が違う", { secret: "other-secret" }],
		["5分より古い", { timestamp: Math.floor(Date.now() / 1000) - 301 }],
	])("署名が%sなら 401 を返し、Agent に渡さない", async (_, options) => {
		const t = setup([]);
		const forwarded = vi.spyOn(t.slack, "fetch");
		const res = await t.slackRequest(
			JSON.stringify({ type: "url_verification", challenge: "abc123" }),
			"application/json",
			options,
		);
		expect(res.status).toBe(401);
		expect(forwarded).not.toHaveBeenCalled();
	});

	it.each([
		[
			"別のワークスペースのイベント",
			JSON.stringify({
				type: "event_callback",
				team_id: "T0OTHER",
				event_id: "Ev9999",
				event: {
					type: "app_mention",
					user: "U0X",
					text: "hi",
					channel: "C0X",
					ts: "1.1",
				},
			}),
			"application/json",
		],
		[
			"ワークスペースの無いイベント",
			JSON.stringify({ type: "event_callback", event_id: "Ev9998", event: {} }),
			"application/json",
		],
		[
			"別のワークスペースのボタン",
			new URLSearchParams({
				payload: JSON.stringify({
					type: "block_actions",
					team: { id: "T0OTHER" },
				}),
			}).toString(),
			"application/x-www-form-urlencoded",
		],
	])(
		"署名が正しくても%sは 403 を返し、Agent に渡さない",
		async (_, body, type) => {
			const t = setup([]);
			const forwarded = vi.spyOn(t.slack, "fetch");
			const res = await t.slackRequest(body, type);
			expect(res.status).toBe(403);
			expect(forwarded).not.toHaveBeenCalled();
		},
	);

	it("署名の無い要求は 401 を返す", async () => {
		const t = setup([]);
		const res = await t.app.request(
			"https://agent.example.com/webhooks/slack",
			{ method: "POST", body: "{}" },
			t.env,
		);
		expect(res.status).toBe(401);
	});

	it("SLACK_SIGNING_SECRET が未設定なら 500 を返す", async () => {
		const t = setup([], { SLACK_SIGNING_SECRET: "" });
		const res = await t.slackRequest(
			JSON.stringify({ type: "url_verification", challenge: "abc123" }),
			"application/json",
			{ secret: "" },
		);
		expect(res.status).toBe(500);
	});
});

describe("POST /webhooks/:platform の振り分け", () => {
	it.each(["unknown", "Slack"])(
		"表に無い %s は 404 を返し、Agent に渡さない",
		async (name) => {
			const t = setup([]);
			const forwarded = vi.spyOn(t.slack, "fetch");
			const res = await t.app.request(
				`https://agent.example.com/webhooks/${name}`,
				{ method: "POST", body: "{}" },
				t.env,
			);
			expect(res.status).toBe(404);
			expect(forwarded).not.toHaveBeenCalled();
		},
	);

	it.each(["teams", "discord"])(
		"secret の無い %s は 500 を返し、Agent に渡さない",
		async (name) => {
			vi.spyOn(console, "error").mockImplementation(() => undefined);
			const t = setup([]);
			const forwarded = vi.spyOn(t.slack, "fetch");
			const res = await t.app.request(
				`https://agent.example.com/webhooks/${name}`,
				{ method: "POST", body: "{}" },
				t.env,
			);
			expect(res.status).toBe(500);
			expect(forwarded).not.toHaveBeenCalled();
		},
	);

	it("SLACK_BOT_TOKEN が無ければ、署名が正しくても 500 を返して Agent に渡さない", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const t = setup([], { SLACK_BOT_TOKEN: undefined });
		const forwarded = vi.spyOn(t.slack, "fetch");
		const res = await t.slackRequest(
			JSON.stringify({ type: "url_verification", challenge: "abc123" }),
			"application/json",
		);
		expect(res.status).toBe(500);
		expect(forwarded).not.toHaveBeenCalled();
	});

	it("事前検証を通った要求は、/webhooks/slack のパスのまま Agent に渡す", async () => {
		const t = setup([]);
		const forwarded = vi.spyOn(t.slack, "fetch");
		const res = await t.slackRequest(
			JSON.stringify({ type: "url_verification", challenge: "abc123" }),
			"application/json",
		);
		expect(res.status).toBe(200);
		const request = forwarded.mock.calls[0]?.[0];
		expect(new URL(request?.url ?? "").pathname).toBe("/webhooks/slack");
	});
});

describe("GET /", () => {
	it("secret がそろっていれば agent の状態を 200 で返す", async () => {
		const t = setup([]);
		const res = await t.app.request("/", {}, t.env);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			agent: "default",
			ready: true,
			platforms: ["slack"],
			missing_secrets: [],
		});
	});

	it("足りない secret があれば名前を挙げて 503 を返す", async () => {
		const t = setup([], { ANTHROPIC_API_KEY: "", GITHUB_WEBHOOK_SECRET: "" });
		const res = await t.app.request("/", {}, t.env);
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({
			ready: false,
			missing_secrets: ["ANTHROPIC_API_KEY", "GITHUB_WEBHOOK_SECRET"],
		});
	});

	it("secret のそろったプラットフォームが無ければ 503 を返す", async () => {
		const t = setup([], {
			SLACK_BOT_TOKEN: undefined,
			SLACK_SIGNING_SECRET: undefined,
		});
		const res = await t.app.request("/", {}, t.env);
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({
			ready: false,
			platforms: [],
			missing_secrets: [],
		});
	});

	it("一部の secret だけが設定されたプラットフォームがあれば、足りない名前を挙げて 503 を返す", async () => {
		const t = setup([], { SLACK_SIGNING_SECRET: " " });
		const res = await t.app.request("/", {}, t.env);
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({
			ready: false,
			platforms: [],
			missing_secrets: ["SLACK_SIGNING_SECRET"],
		});
	});

	it("Agent が答えなければ 503 を返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const app = createApp(() => {
			throw new Error("the Durable Object is down");
		});
		const res = await app.request("/", {}, {} as Env);
		expect(res.status).toBe(503);
	});
});

describe("Outlook と IMAP の連携の route", () => {
	const unused = () => {
		throw new Error("the ingress Agent is not reached");
	};

	it("/oauth/microsoft/start を受け、Microsoft の秘密が無ければ 500 のページを返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { db } = fakeD1();
		const app = createApp(unused);
		const res = await app.request(
			"https://agent.example.com/oauth/microsoft/start?state=x",
			{},
			{ DB: db } as unknown as Env,
		);
		expect(res.status).toBe(500);
		expect(res.headers.get("Content-Type")).toMatch(/text\/html/);
	});

	it("/imap/connect は IMAP の接続を渡したときだけ受け、IMAP_TOKEN_KEY が無ければ 500 のページを返す", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { db } = fakeD1();
		const env = { DB: db } as unknown as Env;
		const path = "https://agent.example.com/imap/connect?state=x";

		const without = await createApp(unused).request(path, {}, env);
		expect(without.status).toBe(404);

		const connect = vi.fn(() => {
			throw new Error("nothing is connected");
		});
		const served = await createApp(unused, { imapConnect: connect }).request(
			path,
			{},
			env,
		);
		expect(served.status).toBe(500);
		expect(served.headers.get("Content-Type")).toMatch(/text\/html/);
		expect(connect).not.toHaveBeenCalled();
	});
});

const DISCORD_KEYS = generateKeyPairSync("ed25519");
const DISCORD_PUBLIC_KEY = Buffer.from(
	DISCORD_KEYS.publicKey.export({ format: "jwk" }).x ?? "",
	"base64url",
).toString("hex");
const DISCORD_BOT_TOKEN = "discord-bot-token";
const DISCORD_GUILD = "1200000000000000000";
const DISCORD_CHANNEL = "1300000000000000000";
const DISCORD_POST = "1400000000000000000";
const DISCORD_ALICE = "1700000000000000000";
const TEAMS_SERVICE_URL = "https://smba.trafficmanager.net/jp/";
const TEAMS_CHANNEL = "19:general@thread.tacv2";
const TEAMS_ROOT = "1700000000001";
const TEAMS_CONVERSATION = `${TEAMS_CHANNEL};messageid=${TEAMS_ROOT}`;
const TEAMS_ALICE = "29:alice";
const TEAMS_TENANT = "00000000-0000-0000-0000-0000000000aa";

/** Every secret and setting of Teams and Discord, so that all three platforms are on. */
const TEAMS_AND_DISCORD: Partial<Env> = {
	TEAMS_APP_ID: "teams-app",
	TEAMS_APP_PASSWORD: "teams-password",
	TEAMS_APP_TENANT_ID: TEAMS_TENANT,
	TEAMS_SERVICE_URL,
	DISCORD_BOT_TOKEN,
	DISCORD_PUBLIC_KEY,
	DISCORD_APPLICATION_ID: "1000000000000000000",
	DISCORD_GUILD_ID: DISCORD_GUILD,
};

/** What the end-to-end cases use of a fake chat: {@link fakeSlackChat}, {@link fakeTeamsChat} or {@link fakeDiscordChat}. */
interface FakeChat {
	fetch(request: Request): Promise<Response>;
	settled(): Promise<void>;
	poster: ThreadPoster;
	outbound: SlackOutbound[];
	reactions: SlackReaction[];
	connect(target: ChatIngress): void;
}

/** One chat platform as the end-to-end cases drive it: its fake, its IDs, and the requests it sends the Worker. */
interface PlatformCase {
	platform: Platform;
	channelId: string;
	/** alice's user ID on the platform. */
	alice: string;
	/** The ID of alice's post that mentions the agent. */
	postId: string;
	/** The thread that post starts, as the platform's adapter names it. */
	threadId: string;
	/** The link to the thread, which the parent issue carries. */
	threadUrl: string;
	/** Where a post at the top level of `channelId` goes. */
	channelThreadId: string;
	chat: () => FakeChat;
	/** The request of alice's post `said`, which mentions the agent. */
	mention: (said: string) => RequestInit;
	/** The request of alice pressing `button` on the card `messageId` in the thread. */
	press: (messageId: string, button: CardButton) => RequestInit;
}

function slackSigned(body: string, contentType: string): RequestInit {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = createHmac("sha256", SLACK_SIGNING_SECRET)
		.update(`v0:${timestamp}:${body}`)
		.digest("hex");
	return {
		method: "POST",
		headers: {
			"Content-Type": contentType,
			"X-Slack-Request-Timestamp": timestamp,
			"X-Slack-Signature": `v0=${signature}`,
		},
		body,
	};
}

function teamsActivity(activity: TeamsActivity): RequestInit {
	return {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: "Bearer bot-framework-jwt",
		},
		body: JSON.stringify(activity),
	};
}

function discordSigned(body: string): RequestInit {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = signBytes(
		null,
		Buffer.from(timestamp + body),
		DISCORD_KEYS.privateKey,
	).toString("hex");
	return {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			"X-Signature-Ed25519": signature,
			"X-Signature-Timestamp": timestamp,
		},
		body,
	};
}

function discordForwarded(data: DiscordForwarded["data"]): RequestInit {
	return {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			[GATEWAY_TOKEN_HEADER]: DISCORD_BOT_TOKEN,
		},
		body: JSON.stringify({
			type: "GATEWAY_MESSAGE_CREATE",
			timestamp: Date.now(),
			data,
		}),
	};
}

const slackCase: PlatformCase = {
	platform: "slack",
	channelId: CHANNEL,
	alice: ALICE,
	postId: THREAD_TS,
	threadId: THREAD_ID,
	threadUrl: THREAD_URL,
	channelThreadId: `slack:${CHANNEL}:`,
	chat: fakeSlackChat,
	mention: (said) =>
		slackSigned(
			JSON.stringify({
				type: "event_callback",
				team_id: "T0ACME",
				event_id: "Ev0001",
				event: {
					type: "app_mention",
					user: ALICE,
					text: `<@${BOT_USER_ID}> ${said}`,
					channel: CHANNEL,
					ts: THREAD_TS,
				},
			}),
			"application/json",
		),
	press: (messageId, button) =>
		slackSigned(
			new URLSearchParams({
				payload: JSON.stringify({
					type: "block_actions",
					team: { id: "T0ACME" },
					user: { id: ALICE },
					channel: { id: CHANNEL },
					message: { ts: messageId, thread_ts: THREAD_TS },
					actions: [{ action_id: button.id, value: button.value }],
				}),
			}).toString(),
			"application/x-www-form-urlencoded",
		),
};

const teamsCase: PlatformCase = {
	platform: "teams",
	channelId: TEAMS_CHANNEL,
	alice: TEAMS_ALICE,
	postId: TEAMS_ROOT,
	threadId: `teams:${teamsPart(TEAMS_CONVERSATION)}:${teamsPart(TEAMS_SERVICE_URL)}`,
	threadUrl: `https://teams.microsoft.com/l/message/${TEAMS_CHANNEL}/${TEAMS_ROOT}`,
	channelThreadId: `teams:${teamsPart(TEAMS_CHANNEL)}:${teamsPart(TEAMS_SERVICE_URL)}`,
	chat: () => fakeTeamsChat(TEAMS_SERVICE_URL),
	mention: (said) =>
		teamsActivity({
			type: "message",
			id: TEAMS_ROOT,
			conversation: { id: TEAMS_CONVERSATION, tenantId: TEAMS_TENANT },
			serviceUrl: TEAMS_SERVICE_URL,
			from: { id: TEAMS_ALICE },
			text: `<at>agent</at> ${said}`,
			entities: [{ type: "mention", mentioned: { id: TEAMS_BOT_ID } }],
		}),
	press: (messageId, button) =>
		teamsActivity({
			type: "message",
			id: "1700000000999",
			conversation: { id: TEAMS_CONVERSATION, tenantId: TEAMS_TENANT },
			serviceUrl: TEAMS_SERVICE_URL,
			from: { id: TEAMS_ALICE },
			replyToId: messageId,
			value: { actionId: button.id, value: button.value },
		}),
};

const discordCase: PlatformCase = {
	platform: "discord",
	channelId: DISCORD_CHANNEL,
	alice: DISCORD_ALICE,
	postId: DISCORD_POST,
	threadId: `discord:${DISCORD_GUILD}:${DISCORD_CHANNEL}:${DISCORD_POST}`,
	threadUrl: `https://discord.com/channels/${DISCORD_GUILD}/${DISCORD_CHANNEL}/${DISCORD_POST}`,
	channelThreadId: `discord:${DISCORD_GUILD}:${DISCORD_CHANNEL}`,
	chat: fakeDiscordChat,
	mention: (said) =>
		discordForwarded({
			id: DISCORD_POST,
			channel_id: DISCORD_CHANNEL,
			guild_id: DISCORD_GUILD,
			author: { id: DISCORD_ALICE },
			content: `<@${DISCORD_BOT_ID}> ${said}`,
			is_mention: true,
		}),
	press: (messageId, button) =>
		discordSigned(
			JSON.stringify({
				type: 3,
				guild_id: DISCORD_GUILD,
				channel: { id: DISCORD_POST, parent_id: DISCORD_CHANNEL },
				member: { user: { id: DISCORD_ALICE } },
				message: { id: messageId },
				data: {
					custom_id: JSON.stringify({ a: button.id, v: button.value }),
				},
			} satisfies DiscordInteraction),
		),
};

/**
 * The Worker's routes in front of one platform's fake chat, with Slack, Teams and Discord all set up and the
 * channel `c.channelId` bound to `acme/app`. GitHub is {@link fakeGitHub} under the real {@link GitHubClient}, the
 * Messages API answers with `script`, and the Durable Object of the Discord Gateway is `gateway`.
 */
function platformFlow(c: PlatformCase, script: Scripted[]) {
	const { db, sqlite } = fakeD1();
	registerUsersIn(sqlite, [
		{ platform: c.platform, userId: c.alice, githubLogin: "alice-gh" },
	]);
	const env = {
		DB: db,
		SLACK_BOT_TOKEN: "xoxb-test",
		SLACK_SIGNING_SECRET,
		...TEAMS_AND_DISCORD,
		ANTHROPIC_API_KEY: "sk-ant-test",
		AGENT_GH_APP_ID: "12345",
		AGENT_GH_APP_PRIVATE_KEY: privateKey,
		AGENT_API_TOKEN: PLANNER_API_TOKEN,
		AGENT_WEBHOOK_SECRET,
		GITHUB_WEBHOOK_SECRET,
	} as unknown as Env;
	const github = fakeGitHub({
		"GET /app": { status: 200, body: { slug: "omni-stove-agent" } },
		"POST /repos/acme/app/issues": {
			status: 201,
			body: { number: 12, html_url: PARENT_URL },
		},
		"POST /repos/acme/app/issues/12/assignees": {
			status: 201,
			body: { number: 12 },
		},
	});
	const client = new GitHubClient({
		appId: env.AGENT_GH_APP_ID,
		privateKey,
		fetch: github.fetch,
		apiUrl: API_URL,
		locale: () => "ja",
	});
	const api = scriptedMessages(script);
	const channels = new ConfigChannelResolver({
		channels: [
			{ platform: c.platform, channelId: c.channelId, repo: "acme/app" },
		],
	});
	const sessions = new Map<string, ThreadSession>();
	const chat = c.chat();
	const ingress = new ChatIngress({
		threads: async (threadId) => {
			let session = sessions.get(threadId);
			if (session === undefined) {
				session = new ThreadSession({
					env,
					run: threadDatabase(),
					threadId,
					schedule: async () => {},
					scheduleNotice: async () => "notice",
					cancelNotice: async () => false,
					github: client,
					messages: api.client,
					channels,
				});
				sessions.set(threadId, session);
			}
			return session;
		},
		poster: () => chat.poster,
		origin: () => ORIGIN,
		env,
	});
	chat.connect(ingress);
	const gateway = {
		ensureRunning: vi.fn<DiscordGatewayHandle["ensureRunning"]>(async () => {}),
	};
	const app = createApp(
		() => ({
			fetch: (request) => chat.fetch(request),
			receivePlannerResult: (threadId, webhook) =>
				ingress.deliverPlannerResult(threadId, webhook),
			receiveResult: (issue, envelope) =>
				ingress.deliverResult(issue, envelope),
			receiveGitHubEvent: (issue, event) =>
				ingress.deliverGitHubEvent(issue, event),
			notifyStalledPullRequest: async () => {},
			watchConflicts: async () => {},
			postCardToChannel: (channel, card) =>
				ingress.postCardToChannel(channel, card),
			deleteFromChannel: (channel, messageId) =>
				ingress.deleteFromChannel(channel, messageId),
			postCardToThread: (threadId, card) => ingress.postCard(threadId, card),
			postToThread: (threadId, markdown) => ingress.post(threadId, markdown),
			postToChannel: (channel, markdown) =>
				ingress.postToChannel(channel, { markdown }),
			runUnattended: async () => null,
			takeApiTurn: async () => {},
			watchRuns: async () => {},
			receiveSlackJoin: async () => {},
			checkChecklistLink: async () => {},
			status: async () => agentStatus("default", env),
		}),
		{
			githubFor: () => client,
			keys: localKeys(ACTIONS_KEY),
			slackTeam: async () => "T0ACME",
			discordGateway: () => gateway,
		},
	);
	const webhook = (init: RequestInit) =>
		app.request(`${ORIGIN}/webhooks/${c.platform}`, init, env);
	const planner = (body: PlannerWebhook) => {
		const raw = JSON.stringify(body);
		return app.request(
			`${ORIGIN}/webhooks/planner`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Planner-Signature": sign(raw, AGENT_WEBHOOK_SECRET),
				},
				body: raw,
			},
			env,
		);
	};
	/** What the agent did in the thread `c.threadId`, in order. */
	const inThread = () =>
		chat.outbound.filter((entry) => entry.threadId === c.threadId);
	return {
		env,
		app,
		api,
		github,
		chat,
		ingress,
		gateway,
		webhook,
		planner,
		inThread,
	};
}

describe.each([slackCase, teamsCase, discordCase])(
	"$platform のチャンネルで",
	(c) => {
		it("メンションに返事して起票し、質問カードのボタンで回答を記録し、チャンネル直下にも投稿する", async () => {
			const t = platformFlow(c, [
				toolUse("request", {
					operation: "open",
					request: "通知設定の画面を作り直したい",
					title: "通知設定の画面を作り直す",
					delegate_all: false,
				}),
				text(`計画しています: ${PARENT_URL}`),
				text("通知の設定を新しい1つの画面にまとめます。"),
			]);

			const mentioned = await t.webhook(
				c.mention("通知設定の画面を作り直したい"),
			);
			expect(mentioned.status).toBe(200);
			await t.chat.settled();
			expect(t.chat.reactions).toEqual([
				{ threadId: c.threadId, messageId: c.postId, emoji: "check" },
			]);
			expect(
				t.github.requests
					.filter((request) => request.path === "/repos/acme/app/issues")
					.map((request) => request.body),
			).toEqual([
				{
					title: "通知設定の画面を作り直す",
					body: parentIssueBody("通知設定の画面を作り直したい", c.threadUrl),
					labels: ["planning"],
				},
			]);
			expect(t.inThread()).toMatchObject([
				{
					kind: "post",
					message: { markdown: `計画しています: ${PARENT_URL}` },
				},
			]);

			const asked = await t.planner(withQuestions);
			expect(await asked.json()).toEqual({ status: "delivered" });
			const card = t
				.inThread()
				.filter((entry) => entry.kind === "post" && isCard(entry.message))
				.at(-1);
			if (card === undefined) {
				throw new Error("no question card was posted to the thread");
			}

			const pressed = await t.webhook(
				c.press(
					card.messageId,
					buttonLabelled(card.message as CardElement, "並べて残す"),
				),
			);
			expect(pressed.status).toBe(200);
			await t.chat.settled();
			const redrawn = t
				.inThread()
				.filter(
					(entry) =>
						entry.kind === "edit" && entry.messageId === card.messageId,
				)
				.at(-1);
			expect(cardTexts(redrawn?.message as CardElement)).toContain(
				`✅ 並べて残す（${chatPlatform(c.platform)?.mention(c.alice)}）`,
			);

			const report = await postMergedPullRequests({
				github: {
					listMergedPullRequests: async () => ({
						pulls: [
							{
								repo: "acme/app",
								number: 21,
								title: "通知設定の画面を作る",
								url: "https://github.com/acme/app/pull/21",
								author: "alice-gh",
								mergedAt: Date.parse("2026-11-30T10:00:00Z"),
							},
						],
						totalCount: 1,
					}),
				},
				messages: {
					create: async () => {
						throw new Error("no summary in this test");
					},
				},
				channels: [
					{
						platform: c.platform,
						channelId: c.channelId,
						repo: "acme/app",
					},
				],
				window: {
					period: "daily",
					since: Date.parse("2026-11-29T23:00:00Z"),
					until: Date.parse("2026-11-30T23:00:00Z"),
				},
				post: (channel, digest) => t.ingress.postToChannel(channel, digest),
			});
			expect(report).toEqual({ posted: 1, empty: 0, failures: 0 });
			const topLevel = t.chat.outbound.at(-1);
			expect(topLevel).toMatchObject({
				kind: "post",
				threadId: c.channelThreadId,
			});
			expect(isCard(topLevel?.message ?? "")).toBe(true);
		});
	},
);

describe("Teams と Discord の組み込み", () => {
	it("3つとも secret がそろえば GET / は3つを挙げ、Discord の Gateway をこの Worker の URL で起こす", async () => {
		const t = platformFlow(discordCase, []);
		const res = await t.app.request(`${ORIGIN}/`, {}, t.env);
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			ready: true,
			platforms: ["slack", "teams", "discord"],
		});
		expect(t.gateway.ensureRunning).toHaveBeenCalledWith(
			`${ORIGIN}/webhooks/discord`,
		);
	});

	it("Discord の interaction でも Gateway を起こし、Gateway が転送した投稿では起こさない", async () => {
		const t = platformFlow(discordCase, [text("何をしましょうか")]);

		const ping = await t.webhook(discordSigned(JSON.stringify({ type: 1 })));
		expect(await ping.json()).toEqual({ type: 1 });
		expect(t.gateway.ensureRunning).toHaveBeenCalledOnce();
		expect(t.gateway.ensureRunning).toHaveBeenCalledWith(
			`${ORIGIN}/webhooks/discord`,
		);

		await t.webhook(discordCase.mention("こんにちは"));
		await t.chat.settled();
		expect(t.inThread()).toMatchObject([
			{ kind: "post", message: { markdown: "何をしましょうか" } },
		]);
		expect(t.gateway.ensureRunning).toHaveBeenCalledOnce();
	});

	it("Gateway を起こせなくても、Discord の interaction には答える", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const t = platformFlow(discordCase, []);
		const failure = new Error("the Durable Object is down");
		t.gateway.ensureRunning.mockRejectedValueOnce(failure);

		const ping = await t.webhook(discordSigned(JSON.stringify({ type: 1 })));
		expect(await ping.json()).toEqual({ type: 1 });
		await vi.waitFor(() =>
			expect(errors).toHaveBeenCalledWith(
				"the Discord Gateway could not be started",
				failure,
			),
		);
	});

	it.each([
		["署名の無い interaction", { method: "POST", body: '{"type":1}' }],
		[
			"署名の後で本文を書き換えた interaction",
			{ ...discordSigned('{"type":1}'), body: '{"type":2}' },
		],
		[
			"bot token の違う転送",
			{
				method: "POST",
				headers: { [GATEWAY_TOKEN_HEADER]: "other-token" },
				body: "{}",
			},
		],
	])(
		"Discord の%sは 401 を返し、Agent にも Gateway にも渡さない",
		async (_, init) => {
			const t = platformFlow(discordCase, []);
			const forwarded = vi.spyOn(t.chat, "fetch");
			const res = await t.webhook(init);
			expect(res.status).toBe(401);
			expect(forwarded).not.toHaveBeenCalled();
			expect(t.gateway.ensureRunning).not.toHaveBeenCalled();
		},
	);

	it("Bearer の無い Teams の activity は 401 を返し、Agent に渡さない", async () => {
		const t = platformFlow(teamsCase, []);
		const forwarded = vi.spyOn(t.chat, "fetch");
		const res = await t.webhook({
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ type: "message" }),
		});
		expect(res.status).toBe(401);
		expect(forwarded).not.toHaveBeenCalled();
	});

	it("Discord の secret がそろわなければ、Gateway の Durable Object に触れない", () => {
		const namespace = {
			idFromName: vi.fn((name: string) => ({ name })),
			get: vi.fn(() => ({ ensureRunning: async () => {} })),
		};
		const base = {
			DISCORD_GATEWAY: namespace,
			DISCORD_BOT_TOKEN,
			DISCORD_PUBLIC_KEY,
		} as unknown as Env;
		expect(discordGatewayFor(base)).toBeNull();
		expect(namespace.get).not.toHaveBeenCalled();

		expect(
			discordGatewayFor({
				...base,
				DISCORD_APPLICATION_ID: "1000000000000000000",
			}),
		).not.toBeNull();
		expect(namespace.idFromName).toHaveBeenCalledWith(DISCORD_GATEWAY_NAME);
	});
});
