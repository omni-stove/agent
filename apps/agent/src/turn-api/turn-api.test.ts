import { afterEach, describe, expect, it, vi } from "vitest";
import { D1ApiTokenStore, sha256Hex } from "../api-tokens/store";
import { fakeD1 } from "../d1.test-helper";
import type { ChatUser, Env, UnattendedRunInput } from "../types";
import { defuseMentions } from "./mentions";
import {
	type ApiTurnJob,
	MAX_PROMPT_LENGTH,
	TURNS_API_PATH,
	TURNS_PER_WINDOW,
	TURNS_WINDOW_MS,
	type TurnApiDeps,
	turnApi,
} from "./route";
import { D1ApiTurnStore, STALE_ACCEPTED_MS } from "./store";

const SECRET = `agt_${"S3cr3t".repeat(7)}x`;
const alice: ChatUser = { platform: "slack", userId: "U0ALICE" };
const PROMPT = "障害を <!channel> と @everyone と <@U0BOB> に";

afterEach(() => {
	vi.restoreAllMocks();
});

async function setup(
	options: {
		answer?: (input: UnattendedRunInput) => Promise<string | null>;
		postToChannel?: () => Promise<string>;
		defer?: (job: ApiTurnJob) => Promise<void>;
	} = {},
) {
	const { db, sqlite } = fakeD1();
	let now = 1_800_000_000_000;
	const clock = () => now;
	const tokens = new D1ApiTokenStore({
		db,
		now: clock,
		newSecret: () => SECRET,
	});
	const issued = await tokens.issue({
		name: "監視 bot",
		issuedBy: alice,
		channel: { platform: "slack", channelId: "C0DEV" },
		locale: "ja",
	});
	if (issued === null) {
		throw new Error("the token was not issued");
	}
	const channelPosts: { channelId: string; markdown: string }[] = [];
	const threadPosts: { threadId: string; markdown: string }[] = [];
	const runs: UnattendedRunInput[] = [];
	const state = { admin: true, member: true, public: true, api: true };
	let posted = 0;
	const deps: TurnApiDeps = {
		tokens,
		turns: new D1ApiTurnStore({ db, now: clock }),
		poster: {
			postToChannel:
				options.postToChannel ??
				(async (channel, markdown) => {
					channelPosts.push({ channelId: channel.channelId, markdown });
					posted += 1;
					return `slack:${channel.channelId}:1700000100.00000${posted}`;
				}),
			postToThread: async (threadId, markdown) => {
				threadPosts.push({ threadId, markdown });
			},
		},
		run: async (input) => {
			runs.push(input);
			return options.answer === undefined
				? "障害は 2 件でした"
				: options.answer(input);
		},
		checks: {
			isAdmin: async (user) => state.admin && user.userId === alice.userId,
			mayUse: async () => state.member,
			isPublic: async () => state.public,
			allowsApi: async () => state.api,
		},
		...(options.defer === undefined ? {} : { defer: options.defer }),
	};
	const app = turnApi(() => deps);
	const pending: Promise<unknown>[] = [];
	const executionCtx = {
		waitUntil: (promise: Promise<unknown>) => {
			pending.push(promise);
		},
		passThroughOnException: () => {},
		props: {},
	} as unknown as ExecutionContext;
	const send = async (
		request: {
			token?: string | null;
			key?: string | null;
			body?: string;
			prompt?: string;
		} = {},
	) => {
		const headers: Record<string, string> = {
			"Content-Type": "application/json",
		};
		const token = request.token === undefined ? SECRET : request.token;
		if (token !== null) {
			headers.Authorization = `Bearer ${token}`;
		}
		const key = request.key === undefined ? "key-1" : request.key;
		if (key !== null) {
			headers["Idempotency-Key"] = key;
		}
		const response = await app.request(
			TURNS_API_PATH,
			{
				method: "POST",
				headers,
				body:
					request.body ?? JSON.stringify({ prompt: request.prompt ?? PROMPT }),
			},
			{} as Env,
			executionCtx,
		);
		await Promise.all(pending.splice(0));
		return response;
	};
	return {
		sqlite,
		tokens,
		token: issued.token,
		state,
		channelPosts,
		threadPosts,
		runs,
		send,
		advance: (ms: number) => {
			now += ms;
		},
		turnRows: () =>
			sqlite
				.prepare(
					"SELECT idempotency_key, status, thread_id, post_url FROM api_turns ORDER BY id",
				)
				.all(),
	};
}

describe("POST /api/turns", () => {
	it("トークンのチャンネルに依頼を投稿して 202 と投稿のリンクを返し、そのスレッドで発行した人として実行して答えを返信する", async () => {
		const t = await setup();
		const response = await t.send();
		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({
			status: "accepted",
			post_url: "https://slack.com/archives/C0DEV/p1700000100000001",
		});
		expect(t.channelPosts).toHaveLength(1);
		const [post] = t.channelPosts;
		expect(post?.channelId).toBe("C0DEV");
		expect(post?.markdown).toContain(
			"API トークン「監視 bot」から次の依頼を受けました",
		);
		expect(post?.markdown).toContain(`> ${defuseMentions(PROMPT)}`);
		expect(t.runs).toEqual([
			{
				requestedBy: alice,
				channelId: "C0DEV",
				threadId: "slack:C0DEV:1700000100.000001",
				prompt: PROMPT,
				previousResult: null,
				trigger: "api",
			},
		]);
		expect(t.threadPosts).toEqual([
			{
				threadId: "slack:C0DEV:1700000100.000001",
				markdown: "障害は 2 件でした",
			},
		]);
		expect(t.turnRows()).toEqual([
			{
				idempotency_key: "key-1",
				status: "answered",
				thread_id: "slack:C0DEV:1700000100.000001",
				post_url: "https://slack.com/archives/C0DEV/p1700000100000001",
			},
		]);
		expect(
			t.sqlite.prepare("SELECT last_used_at FROM api_tokens").get(),
		).toEqual({ last_used_at: 1_800_000_000_000 });
	});

	it("依頼の文の中のメンションは、通知が飛ばない形にして投稿する", async () => {
		const t = await setup();
		await t.send();
		const markdown = t.channelPosts[0]?.markdown ?? "";
		expect(markdown).not.toContain("<!channel>");
		expect(markdown).not.toContain("<@U0BOB>");
		expect(markdown).not.toContain("@everyone");
	});

	it("同じ Idempotency-Key と同じ本文なら、最初の応答を返して 1 回だけ実行する", async () => {
		const t = await setup();
		const first = await t.send();
		const second = await t.send();
		expect(second.status).toBe(202);
		expect(await second.json()).toEqual(await first.json());
		expect(t.runs).toHaveLength(1);
		expect(t.channelPosts).toHaveLength(1);
		expect(t.turnRows()).toHaveLength(1);
	});

	it("同じ Idempotency-Key で本文が違えば 409 を返し、実行しない", async () => {
		const t = await setup();
		await t.send();
		const response = await t.send({ prompt: "別の依頼" });
		expect(response.status).toBe(409);
		expect(t.runs).toHaveLength(1);
	});

	it("キーが違えば別の依頼として実行する", async () => {
		const t = await setup();
		await t.send({ key: "key-1" });
		await t.send({ key: "key-2" });
		expect(t.runs).toHaveLength(2);
	});

	it.each([
		["Authorization の無い", { token: null }],
		["知らないトークンの", { token: `agt_${"x".repeat(43)}` }],
		["形の違うトークンの", { token: "not-a-token" }],
	])("%s依頼は 401 で断る", async (_, request) => {
		const t = await setup();
		const response = await t.send(request);
		expect(response.status).toBe(401);
		expect(response.headers.get("WWW-Authenticate")).toContain("Bearer");
		expect(t.runs).toEqual([]);
		expect(t.channelPosts).toEqual([]);
	});

	it("取り消したトークンは 401 で断る", async () => {
		const t = await setup();
		await t.tokens.revoke("slack", "監視 bot");
		const response = await t.send();
		expect(response.status).toBe(401);
		expect(t.runs).toEqual([]);
		expect(t.channelPosts).toEqual([]);
	});

	it.each([
		["発行した人が管理者でなくなった", "admin", "no longer an admin"],
		["発行した人が agent を使えなくなった", "member", "may no longer use"],
		["チャンネルが公開でなくなった", "public", "no longer a public channel"],
		["チャンネルで API を止めた", "api", "turned off"],
	] as const)("%sトークンは 403 で断る", async (_, flag, error) => {
		const t = await setup();
		t.state[flag] = false;
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const response = await t.send();
		expect(response.status).toBe(403);
		expect(((await response.json()) as { error: string }).error).toContain(
			error,
		);
		expect(t.runs).toEqual([]);
		expect(t.channelPosts).toEqual([]);
		expect(t.turnRows()).toEqual([]);
	});

	it("defer があれば、実行をそれに渡してこの要求の中では実行しない", async () => {
		const jobs: ApiTurnJob[] = [];
		const t = await setup({
			defer: async (job) => {
				jobs.push(job);
			},
		});
		const response = await t.send();
		expect(response.status).toBe(202);
		expect(jobs).toEqual([
			{
				id: expect.any(Number),
				token: t.token,
				threadId: "slack:C0DEV:1700000100.000001",
				prompt: PROMPT,
			},
		]);
		expect(t.runs).toEqual([]);
		expect(t.threadPosts).toEqual([]);
		expect(t.turnRows()).toEqual([
			expect.objectContaining({ status: "running" }),
		]);
	});

	it("defer が失敗したら、この要求の中で実行して答えを返信する", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const t = await setup({
			defer: async () => {
				throw new Error("the schedule could not be written");
			},
		});
		const response = await t.send();
		expect(response.status).toBe(202);
		expect(t.runs).toHaveLength(1);
		expect(t.threadPosts).toEqual([
			{
				threadId: "slack:C0DEV:1700000100.000001",
				markdown: "障害は 2 件でした",
			},
		]);
	});

	it(`トークンごとに 1 時間 ${TURNS_PER_WINDOW} 件を超えたら 429 を返し、1 時間たてばまた受け付ける`, async () => {
		const t = await setup();
		for (let index = 0; index < TURNS_PER_WINDOW; index++) {
			expect((await t.send({ key: `key-${index}` })).status).toBe(202);
			t.advance(1000);
		}
		const limited = await t.send({ key: "key-over" });
		expect(limited.status).toBe(429);
		expect(Number(limited.headers.get("Retry-After"))).toBe(
			TURNS_WINDOW_MS / 1000 - TURNS_PER_WINDOW,
		);
		expect(t.runs).toHaveLength(TURNS_PER_WINDOW);
		expect((await t.send({ key: "key-0" })).status).toBe(202);
		t.advance(TURNS_WINDOW_MS);
		expect((await t.send({ key: "key-over" })).status).toBe(202);
		expect(t.runs).toHaveLength(TURNS_PER_WINDOW + 1);
	});

	it("実行が失敗したら、スレッドに失敗したと知らせる", async () => {
		const t = await setup({
			answer: async () => {
				throw new Error("the model failed");
			},
		});
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect((await t.send()).status).toBe(202);
		expect(t.threadPosts).toEqual([
			{
				threadId: "slack:C0DEV:1700000100.000001",
				markdown:
					"この依頼を調べている途中で失敗しました。時間をおいて、もう一度依頼してください",
			},
		]);
		expect(t.turnRows()).toMatchObject([{ status: "failed" }]);
	});

	it("伝えることが無ければ、そう返信する", async () => {
		const t = await setup({ answer: async () => null });
		await t.send();
		expect(t.threadPosts.map((post) => post.markdown)).toEqual([
			"調べましたが、お伝えすることはありませんでした",
		]);
		expect(t.turnRows()).toMatchObject([{ status: "answered" }]);
	});

	it("投稿に失敗したら 502 を返して何も残さず、同じキーで送り直せる", async () => {
		let fail = true;
		const t = await setup({
			postToChannel: async () => {
				if (fail) {
					throw new Error("slack is down");
				}
				return "slack:C0DEV:1700000100.000009";
			},
		});
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect((await t.send()).status).toBe(502);
		expect(t.turnRows()).toEqual([]);
		expect(t.runs).toEqual([]);
		fail = false;
		expect((await t.send()).status).toBe(202);
		expect(t.runs).toHaveLength(1);
	});

	it("投稿の途中のキーには 409 を返し、長く残ったものは取り直す", async () => {
		const t = await setup();
		t.sqlite
			.prepare(
				"INSERT INTO api_turns (token_id, idempotency_key, body_sha256, status, created_at, updated_at) VALUES (?, 'key-1', ?, 'accepted', ?, ?)",
			)
			.run(
				t.token.id,
				await sha256Hex("x"),
				1_800_000_000_000,
				1_800_000_000_000,
			);
		expect((await t.send({ prompt: "x" })).status).toBe(409);
		t.advance(STALE_ACCEPTED_MS + 1);
		expect((await t.send({ prompt: "x" })).status).toBe(202);
		expect(t.runs).toHaveLength(1);
	});

	it.each([
		["Idempotency-Key の無い", { key: null }],
		["Idempotency-Key に空白のある", { key: "a b" }],
		["Idempotency-Key の長すぎる", { key: "k".repeat(256) }],
		["JSON でない", { body: "prompt=x" }],
		["prompt の無い", { body: "{}" }],
		["prompt の空白だけの", { prompt: "  \n " }],
		["prompt の他の欄のある", { body: '{"prompt":"x","channel":"C1"}' }],
		["prompt の長すぎる", { prompt: "あ".repeat(MAX_PROMPT_LENGTH + 1) }],
	])("%s依頼は 400 で断る", async (_, request) => {
		const t = await setup();
		const response = await t.send(request);
		expect(response.status).toBe(400);
		expect(t.runs).toEqual([]);
		expect(t.turnRows()).toEqual([]);
	});

	it(`prompt は ${MAX_PROMPT_LENGTH} 字までなら受け付ける`, async () => {
		const t = await setup();
		const response = await t.send({
			prompt: "𠮷".repeat(MAX_PROMPT_LENGTH),
		});
		expect(response.status).toBe(202);
	});

	it("トークンと依頼の本文は D1 にもログにも残さない", async () => {
		const logged: unknown[] = [];
		for (const level of ["log", "info", "warn", "error", "debug"] as const) {
			vi.spyOn(console, level).mockImplementation((...args) => {
				logged.push(...args);
			});
		}
		const t = await setup({
			answer: async () => {
				throw new Error("the model failed");
			},
		});
		await t.send();
		await t.send({ prompt: "別の依頼" });
		t.state.admin = false;
		await t.send({ key: "key-2" });
		await t.tokens.revoke("slack", "監視 bot");
		await t.send({ key: "key-3" });

		const tables = ["api_tokens", "api_turns"].map((table) =>
			JSON.stringify(t.sqlite.prepare(`SELECT * FROM ${table}`).all()),
		);
		const logs = logged
			.map((each) =>
				each instanceof Error
					? `${each.message} ${each.stack}`
					: JSON.stringify(each),
			)
			.join("\n");
		for (const text of [...tables, logs]) {
			expect(text).not.toContain(SECRET);
			expect(text).not.toContain("障害");
		}
		expect(logged.length).toBeGreaterThan(0);
	});
});

describe("defuseMentions", () => {
	it.each([
		["<@U0BOB> さん", "@​U0BOB さん"],
		["<!channel> と <!here|here>", "@​channel と @​here"],
		["<!subteam^S01|@devs> へ", "@​devs へ"],
		["<@!123> と <@&456>", "@​123 と @​456"],
		["@everyone @here", "@​everyone @​here"],
		["(@alice)", "(@​alice)"],
	])("%j を通知の飛ばない形にする", (text, expected) => {
		expect(defuseMentions(text)).toBe(expected);
	});

	it("メールアドレスとチャンネルへのリンクはそのままにする", () => {
		expect(defuseMentions("a.b@example.com と <#C0DEV>")).toBe(
			"a.b@example.com と <#C0DEV>",
		);
	});
});
