import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CardElement } from "chat";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type Ingress } from "../app";
import { ChatIngress } from "../chat/ingress";
import { fakeD1 } from "../d1.test-helper";
import { googleConnectUrl } from "../google/link";
import { settingsStoreFor } from "../settings/store";
import type { ChatUser, Env } from "../types";
import { CHECKLIST_COMPLETE_ACTION } from "./card";
import type { ChecklistDeps } from "./desk";
import { D1ChecklistDraftStore } from "./drafts";
import { slackJoinCallback } from "./events";
import { d1ConditionCheck } from "./ports";
import {
	checklistLinked,
	checklistsTurnedOff,
	receiveSlackJoin,
	sweepChecklists,
} from "./service";
import { type ChecklistChat, SlackChecklistPoster } from "./slack";
import { D1ChecklistStore } from "./store";
import type { ChecklistItemTemplate, ChecklistTrigger } from "./types";

const ORIGIN = "https://agent.example.com";
const TEAM = "T0WORK000";
const BOT = "UAGENT000";
const ADMIN = "UADMIN000";
const NEWCOMER: ChatUser = { platform: "slack", userId: "UNEW00000" };
const SIGNING_SECRET = "slack-signing-secret";
const CLIENT_ID = "client-123.apps.googleusercontent.com";
const GRANTED =
	"openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/spreadsheets.readonly";
// Monday, December 28, 2026, 10:00 in Tokyo.
const NOW = Date.UTC(2026, 11, 28, 1, 0);
const DONE = "🎉 「入社の手続き」の項目がすべて完了しました。";

interface Posted {
	kind: "channel" | "thread" | "edit";
	where: string;
	message: CardElement | { markdown: string };
}

let sqlite: DatabaseSync;
let env: Env;
let clock: number;
let store: D1ChecklistStore;
let posted: Posted[];
let invited: { channelId: string; userId: string }[];
let deps: ChecklistDeps;
let pending: Promise<unknown>[];
let joins: number;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	clock = NOW;
	env = {
		DB: d1.db,
		SLACK_BOT_TOKEN: "xoxb-test",
		SLACK_SIGNING_SECRET: SIGNING_SECRET,
		GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID,
		GOOGLE_OAUTH_CLIENT_SECRET: "client-secret",
		GOOGLE_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
	} as unknown as Env;
	store = new D1ChecklistStore(d1.db, () => clock);
	posted = [];
	invited = [];
	pending = [];
	joins = 0;
	let posts = 0;
	const chat: ChecklistChat = {
		postInChannel: async (channelId, card) => {
			posts++;
			posted.push({ kind: "channel", where: channelId, message: card });
			return {
				messageId: `1700000000.00000${posts}`,
				threadId: `slack:${channelId}:1700000000.00000${posts}`,
			};
		},
		postInThread: async (threadId, message) => {
			posts++;
			posted.push({ kind: "thread", where: threadId, message });
			return `1700000001.00000${posts}`;
		},
		edit: async (threadId, messageId, card) => {
			posted.push({
				kind: "edit",
				where: `${threadId} ${messageId}`,
				message: card,
			});
		},
	};
	const settings = settingsStoreFor(env);
	deps = {
		store,
		poster: new SlackChecklistPoster({
			chat,
			invite: async (input) => {
				invited.push(input);
				return { status: "invited" };
			},
		}),
		conditionMet: d1ConditionCheck(d1.db, async () => false),
		allows: async (input) => !(await checklistsTurnedOff(settings, input)),
		now: () => clock,
	};
});

const join = {
	identity: async () => ({ teamId: TEAM, userId: BOT }),
	user: async (userId: string) => ({
		id: userId,
		team_id: TEAM,
		deleted: false,
		is_bot: false,
	}),
};

/** The Worker's routes over an ingress Agent that runs what it is handed after the response, as its schedule does. */
function app() {
	const ingress = {
		receiveSlackJoin: async (payload: Record<string, unknown>) => {
			joins++;
			pending.push(receiveSlackJoin({ deps }, payload, join));
		},
		checkChecklistLink: async (user: ChatUser, kind: "github" | "google") => {
			pending.push(checklistLinked({ deps }, { user, kind }));
		},
		fetch: async () => new Response("handed to the Chat SDK"),
	} as unknown as Ingress;
	return createApp(() => ingress, {
		slackTeam: async () => TEAM,
		google: { fetch: fakeGoogle, now: () => clock },
	});
}

async function settle(): Promise<void> {
	while (pending.length > 0) {
		await Promise.all(pending.splice(0));
	}
}

function signed(routes: ReturnType<typeof app>, body: string) {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = createHmac("sha256", SIGNING_SECRET)
		.update(`v0:${timestamp}:${body}`)
		.digest("hex");
	return routes.request(
		`${ORIGIN}/webhooks/slack`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Slack-Request-Timestamp": timestamp,
				"X-Slack-Signature": `v0=${signature}`,
			},
			body,
		},
		env,
	);
}

function teamJoin(userId: string = NEWCOMER.userId): string {
	return JSON.stringify({
		type: "event_callback",
		team_id: TEAM,
		event_id: "Ev0TEAMJOIN",
		event: {
			type: "team_join",
			user: { id: userId, team_id: TEAM, deleted: false, is_bot: false },
		},
	});
}

async function template(
	values: {
		trigger?: ChecklistTrigger;
		channelId?: string;
		items?: ChecklistItemTemplate[];
	} = {},
) {
	const registered = await store.createTemplate({
		platform: "slack",
		name: "入社の手続き",
		trigger: values.trigger ?? { kind: "team_join" },
		channelId: values.channelId ?? "CONBOARD0",
		items: values.items ?? [
			{
				text: "GitHub を登録する",
				assignee: { kind: "subject" },
				dueBusinessDays: 0,
				condition: { kind: "github" },
			},
			{
				text: "Google と連携する",
				assignee: { kind: "subject" },
				dueBusinessDays: 0,
				condition: { kind: "google" },
			},
		],
		locale: "ja",
		timeZone: "Asia/Tokyo",
		createdBy: ADMIN,
	});
	if (registered === null) {
		throw new Error("the template was not registered");
	}
	return registered;
}

function runs() {
	return sqlite
		.prepare(
			"SELECT id, occurrence, status, subject_id FROM checklist_runs ORDER BY id",
		)
		.all();
}

function linkGitHub(user: ChatUser) {
	sqlite
		.prepare(
			"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES (?, ?, ?, 0)",
		)
		.run(user.platform, user.userId, user.userId.toLowerCase());
}

function idToken(claims: Record<string, unknown>): string {
	const part = (value: unknown) =>
		Buffer.from(JSON.stringify(value)).toString("base64url");
	return `${part({ alg: "RS256", kid: "k" })}.${part(claims)}.signature`;
}

/** Google's token endpoint, exchanging any code for the newcomer's account. */
const fakeGoogle = (async () =>
	Response.json({
		access_token: "ya29.first",
		expires_in: 3599,
		refresh_token: "1//refresh-newcomer",
		scope: GRANTED,
		token_type: "Bearer",
		id_token: idToken({
			iss: "https://accounts.google.com",
			aud: CLIENT_ID,
			sub: "1234",
			email: "newcomer@example.com",
			email_verified: true,
		}),
	})) as unknown as typeof fetch;

/** Goes through the Google linking routes for `user` up to the callback, as their browser does. */
async function linkGoogle(routes: ReturnType<typeof app>, user: ChatUser) {
	const link = await googleConnectUrl(env, ORIGIN, user, "ja", clock);
	if (link === null) {
		throw new Error("Google is not configured");
	}
	expect((await routes.request(link, {}, env)).status).toBe(200);
	const pressed = await routes.request(
		`${ORIGIN}/oauth/google/start`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				"Sec-Fetch-Site": "same-origin",
			},
			body: new URLSearchParams({
				state: new URL(link).searchParams.get("state") ?? "",
			}).toString(),
		},
		env,
	);
	expect(pressed.status).toBe(303);
	const consent = new URL(pressed.headers.get("Location") ?? "");
	const verifier =
		/google_oauth_verifier=([^;]+)/.exec(
			pressed.headers.get("Set-Cookie") ?? "",
		)?.[1] ?? "";
	const params = new URLSearchParams({
		state: consent.searchParams.get("state") ?? "",
		code: "4/code",
	});
	return routes.request(
		`${ORIGIN}/oauth/google/callback?${params}`,
		{ headers: { Cookie: `google_oauth_verifier=${verifier}` } },
		env,
	);
}

function markdowns(): string[] {
	return posted.flatMap((post) =>
		post.kind === "thread" && "markdown" in post.message
			? [post.message.markdown]
			: [],
	);
}

describe("Slack の参加から完了まで", () => {
	it("署名つきの team_join で手順が 1 度だけ始まり、再送では増えず、Google と連携すると完了して知らせが出る", async () => {
		await template();
		linkGitHub(NEWCOMER);
		const routes = app();

		const first = await signed(routes, teamJoin());
		expect(first.status).toBe(200);
		await settle();
		const retry = await signed(routes, teamJoin());
		expect(retry.status).toBe(200);
		await settle();

		expect(joins).toBe(2);
		expect(runs()).toEqual([
			{
				id: 1,
				occurrence: `team_join:${NEWCOMER.userId}`,
				status: "active",
				subject_id: NEWCOMER.userId,
			},
		]);
		expect(invited).toEqual([
			{ channelId: "CONBOARD0", userId: NEWCOMER.userId },
		]);
		expect(posted.filter((post) => post.kind === "channel")).toHaveLength(1);
		const before = await store.items(1);
		expect(before.map((item) => item.completedAt !== null)).toEqual([
			true,
			false,
		]);

		clock = NOW + 60_000;
		const linked = await linkGoogle(routes, NEWCOMER);
		expect(linked.status).toBe(200);
		await settle();

		const after = await store.items(1);
		expect(after.every((item) => item.completedAt !== null)).toBe(true);
		expect(runs()).toMatchObject([{ id: 1, status: "completed" }]);
		expect(markdowns()).toEqual([DONE]);
		expect(posted.at(-1)).toMatchObject({
			kind: "thread",
			where: "slack:CONBOARD0:1700000000.000001",
		});

		clock = NOW + 10 * 60_000;
		await sweepChecklists({ deps });
		expect(markdowns()).toHaveLength(1);
	});

	it("参加のイベントは Chat SDK に渡さず、ほかのイベントは渡す", async () => {
		const routes = app();
		const joined = await signed(routes, teamJoin());
		const other = await signed(
			routes,
			JSON.stringify({
				type: "event_callback",
				team_id: TEAM,
				event: { type: "app_mention", user: "U0ALICE", text: "hi" },
			}),
		);
		await settle();

		expect(await joined.text()).toBe("");
		expect(await other.text()).toBe("handed to the Chat SDK");
	});

	it("署名が合わない team_join は受け取らない", async () => {
		await template();
		const routes = app();
		const body = teamJoin();
		const response = await routes.request(
			`${ORIGIN}/webhooks/slack`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Slack-Request-Timestamp": String(Math.floor(Date.now() / 1000)),
					"X-Slack-Signature": "v0=0000",
				},
				body,
			},
			env,
		);
		await settle();

		expect(response.status).toBe(401);
		expect(joins).toBe(0);
		expect(runs()).toEqual([]);
	});

	it("ingress Agent が受け取れなければ 500 を返し、Slack に再送させる", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const routes = createApp(
			() =>
				({
					receiveSlackJoin: async () => {
						throw new Error("the Durable Object is down");
					},
				}) as unknown as Ingress,
			{ slackTeam: async () => TEAM },
		);

		const response = await signed(routes, teamJoin());

		expect(response.status).toBe(500);
		expect(error).toHaveBeenCalled();
	});
});

describe("receiveSlackJoin", () => {
	it("チャンネルへの参加でそのチャンネルをきっかけにする手順を始め、参加を待つ手順を巡回を待たずに完了にする", async () => {
		await template({
			items: [
				{
					text: "#dev に入る",
					assignee: { kind: "subject" },
					dueBusinessDays: 0,
					condition: { kind: "channel", channelId: "C0DEV0000" },
				},
				{
					text: "PC を受け取る",
					assignee: { kind: "subject" },
					dueBusinessDays: 1,
					condition: null,
				},
			],
		});
		const onboarding = await receiveSlackJoin(
			{ deps },
			JSON.parse(teamJoin()) as Record<string, unknown>,
			join,
		);
		expect(onboarding).toMatchObject({ kind: "started", started: [1] });
		const dev = await store.createTemplate({
			platform: "slack",
			name: "#dev の案内",
			trigger: { kind: "member_joined_channel", channelId: "C0DEV0000" },
			channelId: "C0DEV0000",
			items: [
				{
					text: "README を読む",
					assignee: { kind: "subject" },
					dueBusinessDays: 0,
					condition: null,
				},
			],
			locale: "ja",
			timeZone: "Asia/Tokyo",
			createdBy: ADMIN,
		});
		expect(dev).not.toBeNull();

		const report = await receiveSlackJoin(
			{ deps },
			{
				type: "event_callback",
				team_id: TEAM,
				event: {
					type: "member_joined_channel",
					user: NEWCOMER.userId,
					channel: "C0DEV0000",
					channel_type: "C",
					team: TEAM,
				},
			},
			join,
		);

		expect(report).toEqual({
			kind: "started",
			started: [2],
			failed: 0,
			conditions: { completed: 1, failed: 0 },
		});
		expect((await store.items(1))[0]).toMatchObject({
			completedBy: null,
		});
		expect((await store.items(1))[0]?.completedAt).not.toBeNull();
		expect((await store.items(1))[1]?.completedAt).toBeNull();
	});

	it("チャンネルで手順を止めていると、参加しても始めない", async () => {
		await template();
		await settingsStoreFor(env).setChannelDisabledTools(
			{ platform: "slack", channelId: "CONBOARD0" },
			["checklists"],
			ADMIN,
		);

		const report = await receiveSlackJoin(
			{ deps },
			JSON.parse(teamJoin()) as Record<string, unknown>,
			join,
		);

		expect(report).toEqual({ kind: "started", started: [], failed: 0 });
		expect(runs()).toEqual([]);
		expect(posted).toEqual([]);
	});

	it("止めたチャンネルの手順は、期限が来ても担当に知らせない", async () => {
		await template({
			items: [
				{
					text: "PC を受け取る",
					assignee: { kind: "subject" },
					dueBusinessDays: 0,
					condition: null,
				},
			],
		});
		await receiveSlackJoin(
			{ deps },
			JSON.parse(teamJoin()) as Record<string, unknown>,
			join,
		);
		await settingsStoreFor(env).setChannelDisabledTools(
			{ platform: "slack", channelId: "CONBOARD0" },
			["checklists"],
			ADMIN,
		);
		const before = posted.length;

		const report = await sweepChecklists({ deps });

		expect(report.reminded).toBe(0);
		expect(posted).toHaveLength(before);
		expect((await store.items(1))[0]?.remindedOn).toBe("2026-12-28");
	});

	it("止めたチャンネルでは、決まった時の手順を巡回で始めず、止めるのをやめると始める", async () => {
		await template({
			trigger: { kind: "schedule", cron: "0 9 * * *" },
			items: [
				{
					text: "月次の締めをする",
					assignee: { kind: "user", userId: ADMIN },
					dueBusinessDays: 0,
					condition: null,
				},
			],
		});
		const settings = settingsStoreFor(env);
		const channel = { platform: "slack" as const, channelId: "CONBOARD0" };
		await settings.setChannelDisabledTools(channel, ["checklists"], ADMIN);
		clock = NOW + 24 * 60 * 60 * 1000;

		expect((await sweepChecklists({ deps })).scheduled).toBe(0);
		expect(runs()).toEqual([]);

		await settings.setChannelDisabledTools(channel, null, ADMIN);
		expect((await sweepChecklists({ deps })).scheduled).toBe(1);
		expect(runs()).toHaveLength(1);
	});

	it("ボットの参加では始めない", async () => {
		await template();

		const report = await receiveSlackJoin(
			{ deps },
			{
				type: "event_callback",
				team_id: TEAM,
				event: {
					type: "team_join",
					user: { id: "UBOT00000", team_id: TEAM, is_bot: true },
				},
			},
			join,
		);

		expect(report).toEqual({ kind: "ignored", reason: "bot" });
		expect(runs()).toEqual([]);
	});
});

describe("checklistLinked", () => {
	it("GitHub を登録すると、その人の GitHub を待つ手順だけを完了にする", async () => {
		await template();
		await receiveSlackJoin(
			{ deps },
			JSON.parse(teamJoin()) as Record<string, unknown>,
			join,
		);
		linkGitHub(NEWCOMER);

		const report = await checklistLinked(
			{ deps },
			{ user: NEWCOMER, kind: "github" },
		);

		expect(report).toEqual({ completed: 1, failed: 0 });
		const items = await store.items(1);
		expect(items[0]?.completedAt).not.toBeNull();
		expect(items[1]?.completedAt).toBeNull();
		expect(runs()).toMatchObject([{ status: "active" }]);
	});

	it("ほかの人の連携では何も完了にしない", async () => {
		await template();
		await receiveSlackJoin(
			{ deps },
			JSON.parse(teamJoin()) as Record<string, unknown>,
			join,
		);
		const other: ChatUser = { platform: "slack", userId: "UOTHER000" };
		linkGitHub(other);

		expect(
			await checklistLinked({ deps }, { user: other, kind: "github" }),
		).toEqual({ completed: 0, failed: 0 });
	});
});

describe("slackJoinCallback", () => {
	it("team_join と member_joined_channel のコールバックだけを読み出す", () => {
		const bytes = (value: unknown) =>
			new TextEncoder().encode(JSON.stringify(value));
		expect(
			slackJoinCallback(
				bytes({
					type: "event_callback",
					team_id: TEAM,
					event: { type: "member_joined_channel", user: "U1", channel: "C1" },
				}),
				"application/json; charset=utf-8",
			),
		).toEqual({
			type: "event_callback",
			team_id: TEAM,
			event: { type: "member_joined_channel", user: "U1", channel: "C1" },
		});
		expect(
			slackJoinCallback(
				bytes({
					type: "event_callback",
					event: { type: "app_mention" },
				}),
				"application/json",
			),
		).toBeNull();
		expect(
			slackJoinCallback(
				bytes({ type: "url_verification", challenge: "x" }),
				"application/json",
			),
		).toBeNull();
		expect(
			slackJoinCallback(
				new TextEncoder().encode("payload=%7B%7D"),
				"application/x-www-form-urlencoded",
			),
		).toBeNull();
		expect(
			slackJoinCallback(new TextEncoder().encode("{"), "application/json"),
		).toBeNull();
	});
});

describe("［完了］のボタン", () => {
	it("ChatIngress が手順のカードのボタンを手順に渡し、スレッドの Agent には渡さない", async () => {
		await template({
			items: [
				{
					text: "PC を受け取る",
					assignee: { kind: "subject" },
					dueBusinessDays: 0,
					condition: null,
				},
			],
		});
		await receiveSlackJoin(
			{ deps },
			JSON.parse(teamJoin()) as Record<string, unknown>,
			join,
		);
		const threads = vi.fn(async () => {
			throw new Error("no thread's Agent is reached");
		});
		const ingress = new ChatIngress({
			threads,
			poster: () => {
				throw new Error("nothing is posted outside the press");
			},
			checklists: () => ({
				...deps,
				drafts: new D1ChecklistDraftStore(env.DB, () => clock),
				admins: async () => false,
				names: async () => new Map(),
			}),
		});
		const postEphemeral = vi.fn(async () => undefined);

		await ingress.action({
			actionId: `${CHECKLIST_COMPLETE_ACTION}:0`,
			value: JSON.stringify({ kind: "complete", runId: 1, position: 0 }),
			user: { userId: NEWCOMER.userId },
			threadId: "slack:CONBOARD0:1700000000.000001",
			messageId: "1700000000.000001",
			adapter: { name: "slack", editMessage: vi.fn(async () => undefined) },
			thread: { post: vi.fn(async () => undefined), postEphemeral },
		});

		expect(threads).not.toHaveBeenCalled();
		expect(postEphemeral).toHaveBeenCalledWith(
			NEWCOMER.userId,
			"完了にしました。これですべての項目が終わりです。",
			{ fallbackToDM: false },
		);
		expect(runs()).toMatchObject([{ status: "completed" }]);
		expect(markdowns()).toEqual([DONE]);
	});
});
