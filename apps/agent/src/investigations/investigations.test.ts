import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type Ingress } from "../app";
import type { ChatChannel } from "../channels/resolver";
import { ToolError } from "../conversation/errors";
import { askRepoTool } from "../conversation/tools/ask-repo";
import { fakeD1 } from "../d1.test-helper";
import { GitHubError } from "../github/errors";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	mallory,
} from "../questions/thread.test-helper";
import type { ChatUser, Env, RepoName, ToolContext } from "../types";
import { investigationAnswer, sourceUrl } from "./answer";
import { INVESTIGATOR_WORKFLOW, investigatorRunsUrl } from "./dispatch";
import { INVESTIGATION_TIMEOUT_MS, timeOutInvestigations } from "./expire";
import { investigationJobsFor } from "./jobs";
import type {
	InvestigationSettledListener,
	InvestigationSettlement,
} from "./settled";
import { D1InvestigationStore } from "./store";
import type { InvestigatorWebhook } from "./types";
import { parseInvestigatorWebhook } from "./validate";
import {
	d1InvestigationsWebhookStores,
	investigationsWebhook,
} from "./webhook";

const SECRET = "webhook-secret";
const REPO: RepoName = "acme/app";
const CHANNEL: ChatChannel = { platform: "slack", channelId: "C1" };
const THREAD = "slack:C1:1700000000.000001";
const NOW = Date.UTC(2026, 11, 16, 1, 0);
const ID = "0123456789abcdef0123456789abcdef";
const COMMIT = "c".repeat(40);
const RUN_URL = "https://github.com/acme/app/actions/runs/9001";

let sqlite: DatabaseSync;
let env: Env;
let clock: number;
let store: D1InvestigationStore;
let fake: ReturnType<typeof fakeGitHubOperations>;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	env = { DB: d1.db, AGENT_WEBHOOK_SECRET: SECRET } as unknown as Env;
	clock = NOW;
	store = new D1InvestigationStore(d1.db, () => clock);
	fake = fakeGitHubOperations();
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
});

function record(values: { id?: string; locale?: "ja" | "en" } = {}) {
	return store.record({
		id: values.id ?? ID,
		repo: REPO,
		channel: CHANNEL,
		threadId: THREAD,
		locale: values.locale ?? "ja",
		requestedBy: "alice-gh",
		question: "注文を CSV で書き出せるか",
	});
}

function statusOf(id = ID) {
	return sqlite
		.prepare(
			"SELECT status, run_url, settled_at FROM investigations WHERE id = ?",
		)
		.get(id);
}

function webhook(
	overrides: Partial<InvestigatorWebhook> = {},
): InvestigatorWebhook {
	return {
		investigation_id: ID,
		repo: REPO,
		commit: COMMIT,
		run_id: "9001",
		run_url: RUN_URL,
		status: "answered",
		result: {
			answer: "注文一覧から CSV で書き出せる。",
			sources: [
				{ path: "src/orders/export.ts", start_line: 10, end_line: 42 },
				{ path: "src/orders/export.ts", start_line: 10, end_line: 42 },
			],
			findings: [
				{
					requirement: "注文を CSV で書き出せる",
					verdict: "supported",
					reason: "書き出しの処理がある",
					sources: [
						{ path: "src/orders/export.ts", start_line: 10, end_line: 10 },
					],
				},
				{
					requirement: "書き出す列を選べる",
					verdict: "needs_development",
					reason: "列は固定",
					sources: [],
				},
			],
		},
		error: "",
		usage: {
			provider: "claude",
			model: "claude-sonnet-5-5",
			input_tokens: 1000,
			output_tokens: 200,
			cache_read_input_tokens: null,
			cache_creation_input_tokens: null,
			cost_usd: 0.25,
			duration_ms: 60000,
		},
		...overrides,
	};
}

describe("investigator-webhook.schema.json", () => {
	it("答えた本文と失敗した本文を通し、1 より小さい行は断る", () => {
		const failed = webhook({ status: "failed", result: null, error: "x" });
		expect(parseInvestigatorWebhook(webhook()).ok).toBe(true);
		expect(parseInvestigatorWebhook(failed).ok).toBe(true);
		const zero = webhook();
		zero.result?.sources.push({ path: "a.ts", start_line: 0, end_line: 1 });
		expect(parseInvestigatorWebhook(zero)).toMatchObject({ ok: false });
	});
});

describe("investigationAnswer", () => {
	it("答えと要件ごとの判定と理由を出し、根拠は commit で固定した行の範囲のリンクにする", () => {
		const body = webhook();
		const text = investigationAnswer({
			repo: REPO,
			commit: COMMIT,
			result: body.result ?? { answer: "", sources: [], findings: [] },
			runUrl: RUN_URL,
			locale: "ja",
		});
		const base = `https://github.com/${REPO}/blob/${COMMIT}/src/orders/export.ts`;
		expect(text).toBe(
			[
				"**acme/app のコードを調べた答え**",
				"注文一覧から CSV で書き出せる。",
				[
					"**要件ごとの判定**",
					"- **対応済み** 注文を CSV で書き出せる: 書き出しの処理がある",
					`  根拠: [src/orders/export.ts L10](${base}#L10)`,
					"- **開発が要る** 書き出す列を選べる: 列は固定",
				].join("\n"),
				["**根拠**", `- [src/orders/export.ts L10-L42](${base}#L10-L42)`].join(
					"\n",
				),
				`調べた run: ${RUN_URL}`,
			].join("\n\n"),
		);
	});

	it("英語のスレッドでは見出しと判定を英語で出す", () => {
		const text = investigationAnswer({
			repo: REPO,
			commit: COMMIT,
			result: {
				answer: "Yes.",
				sources: [],
				findings: [
					{
						requirement: "SSO",
						verdict: "configurable",
						reason: "set SSO_URL",
						sources: [],
					},
				],
			},
			runUrl: RUN_URL,
			locale: "en",
		});
		expect(text).toContain("- **Configurable** SSO: set SSO_URL");
		expect(text).not.toContain("**Sources**");
	});

	it("パスの文字は URL に合わせて符号化し、.. を含むパスにはリンクを張らない", () => {
		const spaced = { path: "./docs/使い方 #1.md", start_line: 5, end_line: 3 };
		const outside = { path: "../other/x.ts", start_line: 1, end_line: 1 };
		const encoded = "docs/%E4%BD%BF%E3%81%84%E6%96%B9%20%231.md";
		expect(sourceUrl(REPO, COMMIT, spaced)).toBe(
			`https://github.com/${REPO}/blob/${COMMIT}/${encoded}#L3-L5`,
		);
		expect(sourceUrl(REPO, COMMIT, outside)).toBeNull();
	});
});

describe("POST /webhooks/investigations", () => {
	let posts: { threadId: string; markdown: string }[];
	let failPost: boolean;

	beforeEach(() => {
		posts = [];
		failPost = false;
	});

	function sign(body: string, secret = SECRET) {
		return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
	}

	function send(
		value: unknown,
		signature?: string,
		onSettled?: InvestigationSettledListener,
	) {
		const body = JSON.stringify(value);
		const app = investigationsWebhook(
			() => ({
				poster: {
					post: async (threadId, markdown) => {
						if (failPost) {
							throw new Error("slack is down");
						}
						posts.push({ threadId, markdown });
					},
				},
			}),
			(e) => ({ ...d1InvestigationsWebhookStores(e), investigations: store }),
			onSettled === undefined ? undefined : () => onSettled,
		);
		return app.request(
			"https://agent.example.com/webhooks/investigations",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Investigator-Signature": signature ?? sign(body),
				},
				body,
			},
			env,
		);
	}

	function usageRows() {
		return sqlite
			.prepare(
				"SELECT source, repo, issue_number, thread_id, run_id FROM llm_usage",
			)
			.all();
	}

	it("署名が違えば 401、schema に合わない本文と答えの無い answered は 400 で断り、何も出さない", async () => {
		await record();
		const badId = webhook({ investigation_id: "../x" });
		expect((await send(webhook(), "sha256=00")).status).toBe(401);
		expect((await send({ ...webhook(), status: "other" })).status).toBe(400);
		expect((await send(badId)).status).toBe(400);
		expect((await send(webhook({ result: null }))).status).toBe(400);
		expect((await send(webhook({ commit: "main" }))).status).toBe(400);
		expect((await send(webhook({ repo: "acme/other" }))).status).toBe(400);
		expect(posts).toEqual([]);
		expect(statusOf()).toMatchObject({ status: "dispatched" });
		expect(usageRows()).toEqual([]);
	});

	it("答えを質問のスレッドに出して answered にし、usage をスレッドつきで残す", async () => {
		await record();
		const response = await send(webhook());
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: "answered" });
		expect(posts).toHaveLength(1);
		expect(posts[0]?.threadId).toBe(THREAD);
		expect(posts[0]?.markdown).toContain("注文一覧から CSV で書き出せる。");
		expect(posts[0]?.markdown).toContain(
			`https://github.com/${REPO}/blob/${COMMIT}/src/orders/export.ts#L10-L42`,
		);
		expect(statusOf()).toEqual({
			status: "answered",
			run_url: RUN_URL,
			settled_at: NOW,
		});
		expect(usageRows()).toEqual([
			{
				source: "investigator",
				repo: REPO,
				issue_number: null,
				thread_id: THREAD,
				run_id: "9001",
			},
		]);
	});

	it("同じ結果が2度届いても、2度目は duplicate で何も出さず usage も数えない", async () => {
		await record();
		await send(webhook());
		const again = await send(webhook());
		expect(await again.json()).toEqual({ status: "duplicate" });
		expect(posts).toHaveLength(1);
		expect(usageRows()).toHaveLength(1);
	});

	it("failed は答えられなかったことと理由と run をスレッドに出す", async () => {
		await record();
		const response = await send(
			webhook({
				status: "failed",
				result: null,
				commit: "",
				error: "the agent ran out of turns",
				usage: null,
			}),
		);
		expect(await response.json()).toEqual({ status: "failed" });
		expect(posts).toEqual([
			{
				threadId: THREAD,
				markdown: `acme/app への質問に答えられませんでした（the agent ran out of turns）。run: ${RUN_URL}`,
			},
		]);
		expect(statusOf()).toMatchObject({ status: "failed" });
	});

	it("時間切れのあとに届いた答えも出す", async () => {
		await record();
		clock = NOW + INVESTIGATION_TIMEOUT_MS;
		await store.timeOut(NOW);
		const response = await send(webhook());
		expect(await response.json()).toEqual({ status: "answered" });
		expect(posts).toHaveLength(1);
	});

	it("記録の無い質問の結果は ignored で何も出さない", async () => {
		const response = await send(webhook());
		expect(await response.json()).toEqual({ status: "ignored" });
		expect(posts).toEqual([]);
		expect(usageRows()).toMatchObject([
			{ source: "investigator", thread_id: null },
		]);
	});

	it("スレッドに出せなければ dispatched に戻して 500 を返し、送り直しで出す", async () => {
		await record();
		failPost = true;
		expect((await send(webhook())).status).toBe(500);
		expect(statusOf()).toEqual({
			status: "dispatched",
			run_url: null,
			settled_at: null,
		});
		expect(usageRows()).toEqual([]);
		failPost = false;
		expect(await (await send(webhook())).json()).toEqual({
			status: "answered",
		});
		expect(posts).toHaveLength(1);
	});

	describe("終わったことを知らせる関数", () => {
		let told: InvestigationSettlement[];
		const listener: InvestigationSettledListener = async (settlement) => {
			told.push(settlement);
		};

		beforeEach(() => {
			told = [];
		});

		it("渡さなければ、答えの投稿と応答と usage は渡したときと同じ", async () => {
			await record();
			const without = await send(webhook());
			const withoutPosts = posts.splice(0);
			const withoutUsage = usageRows();
			sqlite.exec("DELETE FROM llm_usage");
			sqlite.exec(
				"UPDATE investigations SET status = 'dispatched', run_url = NULL, settled_at = NULL",
			);
			const withListener = await send(webhook(), undefined, listener);

			expect(without.status).toBe(200);
			expect(await without.json()).toEqual(await withListener.json());
			expect(withoutPosts).toEqual(posts);
			expect(withoutUsage).toEqual(usageRows());
			expect(told).toHaveLength(1);
		});

		it("答えを出したあと、調査の記録と答えつきで知らせる", async () => {
			await record();
			const sent = webhook();
			await send(sent, undefined, async (settlement) => {
				expect(posts).toHaveLength(1);
				told.push(settlement);
			});
			expect(told).toEqual([
				{
					outcome: "answered",
					investigation: expect.objectContaining({
						id: ID,
						status: "answered",
						threadId: THREAD,
						question: "注文を CSV で書き出せるか",
					}),
					commit: COMMIT,
					result: sent.result,
					runUrl: RUN_URL,
				},
			]);
		});

		it("失敗も理由つきで知らせ、duplicate や投稿に失敗したときは知らせない", async () => {
			await record();
			const failed = webhook({
				status: "failed",
				result: null,
				commit: "",
				error: " out of turns ",
				usage: null,
			});
			failPost = true;
			await send(failed, undefined, listener);
			expect(told).toEqual([]);
			failPost = false;
			await send(failed, undefined, listener);
			await send(failed, undefined, listener);
			expect(told).toEqual([
				{
					outcome: "failed",
					investigation: expect.objectContaining({ id: ID, status: "failed" }),
					error: "out of turns",
					runUrl: RUN_URL,
				},
			]);
		});

		it("Worker では、知らせる関数の終わりを待たずに応答し、waitUntil に渡す", async () => {
			await record();
			let release = () => {};
			const listening = new Promise<void>((resolve) => {
				release = resolve;
			});
			const waited: Promise<unknown>[] = [];
			const app = investigationsWebhook(
				() => ({
					poster: {
						post: async (threadId, markdown) => {
							posts.push({ threadId, markdown });
						},
					},
				}),
				(e) => ({ ...d1InvestigationsWebhookStores(e), investigations: store }),
				() => async (settlement) => {
					await listening;
					told.push(settlement);
				},
			);
			const body = JSON.stringify(webhook());
			const response = await app.request(
				"https://agent.example.com/webhooks/investigations",
				{
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"X-Investigator-Signature": sign(body),
					},
					body,
				},
				env,
				{
					waitUntil: (task: Promise<unknown>) => {
						waited.push(task);
					},
					passThroughOnException: () => {},
					props: {},
				} as unknown as ExecutionContext,
			);
			expect(await response.json()).toEqual({ status: "answered" });
			expect(told).toEqual([]);
			expect(waited).toHaveLength(1);
			release();
			await Promise.all(waited);
			expect(told).toHaveLength(1);
		});

		it("知らせる関数が失敗しても、投稿と応答と usage は変わらずログに出す", async () => {
			await record();
			const response = await send(webhook(), undefined, async () => {
				throw new Error("D1 is down");
			});
			expect(await response.json()).toEqual({ status: "answered" });
			expect(posts).toHaveLength(1);
			expect(usageRows()).toHaveLength(1);
			expect(console.error).toHaveBeenCalledWith(
				expect.stringContaining(`the investigation ${ID}`),
				expect.any(Error),
			);
		});
	});
});

describe("timeOutInvestigations", () => {
	it("dispatch から15分たっても結果の届かない質問だけを timed_out にし、スレッドの言葉で答えられなかったと出す", async () => {
		await record();
		clock = NOW + 60_000;
		await record({ id: "f".repeat(32), locale: "en" });
		const posts: { threadId: string; markdown: string }[] = [];
		const poster = {
			post: async (threadId: string, markdown: string) => {
				posts.push({ threadId, markdown });
			},
		};

		const sweep = () =>
			timeOutInvestigations({ store, poster, now: () => clock });

		clock = NOW + INVESTIGATION_TIMEOUT_MS - 1;
		expect((await sweep()).timedOut).toEqual([]);

		clock = NOW + INVESTIGATION_TIMEOUT_MS;
		const report = await sweep();
		expect(report.timedOut.map((each) => each.id)).toEqual([ID]);
		expect(posts).toEqual([
			{
				threadId: THREAD,
				markdown: `acme/app への質問は、15 分たっても答えが届かなかったので答えられませんでした。Actions の run を確かめてください: ${investigatorRunsUrl(REPO)}`,
			},
		]);
		expect(statusOf()).toMatchObject({ status: "timed_out" });
		expect(statusOf("f".repeat(32))).toMatchObject({ status: "dispatched" });

		clock = NOW + 60_000 + INVESTIGATION_TIMEOUT_MS;
		await sweep();
		expect(posts[1]?.markdown).toContain("No answer to the question");
		expect((await sweep()).timedOut).toEqual([]);
	});

	it("スレッドに出せなかった質問も timed_out のままにして報告する", async () => {
		await record();
		clock = NOW + INVESTIGATION_TIMEOUT_MS;
		const report = await timeOutInvestigations({
			store,
			poster: {
				post: async () => {
					throw new Error("slack is down");
				},
			},
			now: () => clock,
		});
		expect(report.unposted.map((each) => each.id)).toEqual([ID]);
		expect(statusOf()).toMatchObject({ status: "timed_out" });
	});

	it("時間切れにした質問を、投稿のあとに記録つきで知らせ、知らせる関数が失敗しても次へ進む", async () => {
		await record();
		await record({ id: "f".repeat(32) });
		clock = NOW + INVESTIGATION_TIMEOUT_MS;
		const events: string[] = [];
		const report = await timeOutInvestigations({
			store,
			poster: {
				post: async () => {
					events.push("post");
				},
			},
			now: () => clock,
			onSettled: async (settlement) => {
				events.push(`${settlement.outcome} ${settlement.investigation.id}`);
				throw new Error("D1 is down");
			},
		});
		expect(report.timedOut).toHaveLength(2);
		expect(events).toEqual([
			"post",
			`timed_out ${ID}`,
			"post",
			`timed_out ${"f".repeat(32)}`,
		]);
		expect(console.error).toHaveBeenCalledTimes(2);
	});
});

describe("ask_repo", () => {
	const tool = () =>
		askRepoTool({
			store,
			github: fake.github,
			users: fakeUsers(),
			repo: REPO,
			channel: CHANNEL,
		});

	function context(user: ChatUser = alice): ToolContext {
		return {
			env,
			threadId: THREAD,
			user,
			files: [],
			locale: "ja",
			timeZone: "Asia/Tokyo",
		};
	}

	function dispatches() {
		return fake.calls.filter((call) => call.method === "dispatchWorkflow");
	}

	function rows() {
		return sqlite
			.prepare(
				"SELECT id, repo, platform, channel_id, thread_id, locale, requested_by, question, status FROM investigations",
			)
			.all();
	}

	it("質問を記録して investigator.yml を question と investigation-id で dispatch し、調べていると run の一覧を返す", async () => {
		const output = await tool().run(
			{ question: "  注文を CSV で書き出せるか  " },
			context(),
		);
		const [row] = rows() as { id: string }[];
		expect(output).toEqual({
			reply: `acme/app のコードを調べています。答えはこのスレッドに出します。Actions の run: ${investigatorRunsUrl(REPO)}`,
			investigation_id: row?.id,
		});
		expect(row).toEqual({
			id: expect.stringMatching(/^[0-9a-f]{32}$/),
			repo: REPO,
			platform: "slack",
			channel_id: "C1",
			thread_id: THREAD,
			locale: "ja",
			requested_by: "alice-gh",
			question: "注文を CSV で書き出せるか",
			status: "dispatched",
		});
		expect(dispatches()).toEqual([
			{
				method: "dispatchWorkflow",
				input: {
					repo: REPO,
					workflow: INVESTIGATOR_WORKFLOW,
					inputs: {
						question: "注文を CSV で書き出せるか",
						"investigation-id": row?.id,
					},
				},
			},
		]);
	});

	it("investigator.yml の無い repo には install.sh --investigator を案内し、記録を残さない", async () => {
		fake.missingWorkflows.add(`${REPO}/${INVESTIGATOR_WORKFLOW}`);
		const error = await tool()
			.run({ question: "注文を CSV で書き出せるか" }, context())
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ToolError);
		expect(error).toMatchObject({
			final: true,
			message: expect.stringContaining(
				"omni-stove/.github の install.sh --investigator",
			),
		});
		expect(rows()).toEqual([]);
	});

	it("GitHub が dispatch を断れば理由を final で伝え、記録を残さない", async () => {
		fake.github.dispatchWorkflow = async () => {
			throw new GitHubError("dispatch", "権限がありません", 403, "403");
		};
		await expect(
			tool().run({ question: "注文を CSV で書き出せるか" }, context()),
		).rejects.toMatchObject({ final: true });
		expect(rows()).toEqual([]);
	});

	it("空や長すぎる質問は直せる誤りとして、登録の無い人は final で断り、dispatch しない", async () => {
		const ask = (question: string, user?: ChatUser) =>
			tool().run({ question }, context(user));
		await expect(ask("  ")).rejects.toMatchObject({ final: false });
		await expect(ask("x".repeat(10_001))).rejects.toMatchObject({
			final: false,
		});
		await expect(ask("CSV", mallory)).rejects.toMatchObject({ final: true });
		expect(dispatches()).toEqual([]);
		expect(rows()).toEqual([]);
	});
});

describe("Worker への配線", () => {
	it("createApp が /webhooks/investigations を受け、答えを ingress の postToThread で質問のスレッドに出す", async () => {
		await record();
		const posts: { threadId: string; markdown: string }[] = [];
		const ingress = {
			async postToThread(threadId: string, markdown: string) {
				posts.push({ threadId, markdown });
			},
		} as unknown as Ingress;
		const app = createApp(() => ingress, {
			investigationsStoresFor: (e) => ({
				...d1InvestigationsWebhookStores(e),
				investigations: store,
			}),
		});
		const body = JSON.stringify(webhook());
		const res = await app.request(
			"https://agent.example.com/webhooks/investigations",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Investigator-Signature": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
				},
				body,
			},
			env,
		);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "answered" });
		expect(posts).toEqual([
			{ threadId: THREAD, markdown: expect.stringContaining(COMMIT) },
		]);
	});

	it("createApp は答えたあと、メールの返信の流れに調査の終わりを ingress から投稿できる形で知らせる", async () => {
		await record();
		const posts: { threadId: string; markdown: string }[] = [];
		const ingress = {
			async postToThread(threadId: string, markdown: string) {
				posts.push({ threadId, markdown });
			},
		} as unknown as Ingress;
		const told: InvestigationSettlement[] = [];
		const app = createApp(() => ingress, {
			investigationsStoresFor: (e) => ({
				...d1InvestigationsWebhookStores(e),
				investigations: store,
			}),
			investigationSettledFor: (_env, poster) => async (settlement) => {
				told.push(settlement);
				await poster.postToThread(THREAD, "下書きを保存しました");
			},
		});
		const body = JSON.stringify(webhook());
		await app.request(
			"https://agent.example.com/webhooks/investigations",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Investigator-Signature": `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`,
				},
				body,
			},
			env,
		);

		expect(told).toEqual([
			expect.objectContaining({
				outcome: "answered",
				investigation: expect.objectContaining({ id: ID }),
			}),
		]);
		expect(posts.map((post) => post.markdown)).toEqual([
			expect.stringContaining(COMMIT),
			"下書きを保存しました",
		]);
	});

	it("定期の処理の timeOutInvestigations は D1 の質問を時間切れにして、渡した poster でスレッドに出す", async () => {
		await record();
		vi.useFakeTimers({ now: NOW + INVESTIGATION_TIMEOUT_MS });
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		try {
			const posts: string[] = [];
			const told: string[] = [];
			const jobs = investigationJobsFor(
				env,
				{
					post: async (threadId) => {
						posts.push(threadId);
					},
				},
				async (settlement) => {
					told.push(`${settlement.outcome} ${settlement.investigation.id}`);
				},
			);

			const report = await jobs.timeOutInvestigations();

			expect(report.timedOut.map((each) => each.id)).toEqual([ID]);
			expect(posts).toEqual([THREAD]);
			expect(told).toEqual([`timed_out ${ID}`]);
			expect(statusOf()).toMatchObject({ status: "timed_out" });
		} finally {
			vi.useRealTimers();
		}
	});
});
