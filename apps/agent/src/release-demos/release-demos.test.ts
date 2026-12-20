import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CardElement } from "chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../channels/resolver";
import { D1ChannelBindings } from "../channels/store";
import { ToolError } from "../conversation/errors";
import { releaseDemoTool } from "../conversation/tools/release-demo";
import { fakeD1 } from "../d1.test-helper";
import { GitHubError } from "../github/errors";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	mallory,
} from "../questions/thread.test-helper";
import { D1SettingsStore } from "../settings/store";
import type { ChatUser, Env, RepoName, ToolContext } from "../types";
import {
	handleReleaseDemoAction,
	type ReleaseDemoActionEvent,
} from "./actions";
import { parseReleaseDemoAction, RELEASE_DEMO_ACTION_PREFIX } from "./card";
import { RELEASE_DEMO_WORKFLOW } from "./desk";
import { D1ReleaseDemoStore } from "./store";
import type { ReleaseDemoWebhook } from "./types";
import { releaseDemosWebhook } from "./webhook";

const SECRET = "webhook-secret";
const REPO: RepoName = "acme/app";
const CHANNEL: ChatChannel = { platform: "slack", channelId: "C1" };
const NOW = Date.UTC(2026, 11, 15, 1, 0);
const DRAFT = "0123456789abcdef0123456789abcdef";
const REMADE = "fedcba9876543210fedcba9876543210";
const THREAD = "slack:C1:1700000000.000001";
const RUN_URL = "https://github.com/acme/app/actions/runs/9001";

let sqlite: DatabaseSync;
let db: D1Database;
let env: Env;
let fake: ReturnType<typeof fakeGitHubOperations>;
let store: D1ReleaseDemoStore;
let settings: D1SettingsStore;

beforeEach(async () => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	db = d1.db;
	env = { DB: db, AGENT_WEBHOOK_SECRET: SECRET } as unknown as Env;
	fake = fakeGitHubOperations();
	store = new D1ReleaseDemoStore(db, () => NOW);
	settings = new D1SettingsStore(db, () => NOW);
	await new D1ChannelBindings(db, () => NOW).bind({
		channel: CHANNEL,
		repo: REPO,
		actor: "admin",
	});
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
});

function webhook(
	overrides: Partial<ReleaseDemoWebhook> = {},
): ReleaseDemoWebhook {
	return {
		repo: REPO,
		run_id: "9001",
		run_url: RUN_URL,
		kind: "drafted",
		mode: "draft",
		trigger: "release",
		product: "app",
		version: "v1.4.0",
		range: { base: "a".repeat(40), head: "b".repeat(40) },
		draft_id: DRAFT,
		previous_draft_id: "",
		urls: {
			video: `https://cdn.example.com/drafts/${DRAFT}/demo.mp4`,
			poster: `https://cdn.example.com/drafts/${DRAFT}/poster.jpg`,
			gif: `https://cdn.example.com/drafts/${DRAFT}/demo.gif`,
			manifest: `https://cdn.example.com/drafts/${DRAFT}/manifest.json`,
		},
		script: {
			headline: "注文の取り消しが画面からできるようになった",
			scenes: [
				{
					kind: "ui",
					title: "注文を取り消す",
					caption: "注文の詳細から取り消せる",
					prs: ["acme/app#12"],
					surface: REPO,
					path: "/orders/1",
					steps: [
						{
							action: "click",
							selector: "text=取り消す",
							value: "",
							caption: "",
						},
					],
					highlight: "",
					points: ["注文の詳細から取り消せる"],
					diagram: [],
				},
				{
					kind: "card",
					title: "在庫がすぐ戻る",
					caption: "取り消した分の在庫がすぐ戻る",
					prs: ["acme/api#40"],
					surface: "",
					path: "",
					steps: [],
					highlight: "",
					points: ["在庫がすぐ戻る"],
					diagram: ["取り消す", "在庫が戻る"],
				},
			],
		},
		prs: [
			{
				repo: REPO,
				number: 12,
				title: "注文の取り消し",
				url: "https://github.com/acme/app/pull/12",
			},
		],
		fallbacks: [{ scene: 0, error: "selector not found" }],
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

async function recordDraft(
	values: {
		draftId?: string;
		status?: string;
		threadId?: string;
		decidedBy?: string | null;
	} = {},
) {
	const body = webhook({ draft_id: values.draftId ?? DRAFT });
	await store.record({
		draftId: body.draft_id,
		repo: REPO,
		product: body.product,
		version: body.version,
		range: body.range,
		previousDraftId: null,
		channel: CHANNEL,
		threadId: values.threadId ?? THREAD,
		urls: body.urls,
		script: body.script ?? { headline: "", scenes: [] },
		prs: body.prs,
		fallbacks: body.fallbacks,
		runUrl: RUN_URL,
	});
	if (values.status !== undefined && values.status !== "drafted") {
		sqlite
			.prepare(
				"UPDATE release_demos SET status = ?, decided_at = ?, decided_by = ? WHERE draft_id = ?",
			)
			.run(
				values.status,
				NOW,
				values.decidedBy ?? "alice-gh",
				values.draftId ?? DRAFT,
			);
	}
}

function statusOf(draftId = DRAFT) {
	return sqlite
		.prepare(
			"SELECT status, decided_by, thread_id, published_urls FROM release_demos WHERE draft_id = ?",
		)
		.get(draftId);
}

function dispatches() {
	return fake.calls.filter((call) => call.method === "dispatchWorkflow");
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

function buttons(card: CardElement): { id: string; value?: string }[] {
	const found: { id: string; value?: string }[] = [];
	walk(card, (node) => {
		if (node.type === "button") {
			found.push(node as unknown as { id: string; value?: string });
		}
	});
	return found;
}

describe("POST /webhooks/release-demos", () => {
	let cards: { at: ChatChannel | string; card: CardElement }[];
	let posts: { threadId: string; markdown: string }[];

	beforeEach(() => {
		cards = [];
		posts = [];
	});

	function sign(body: string, secret = SECRET) {
		return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
	}

	function send(value: unknown, signature?: string) {
		const body = JSON.stringify(value);
		const app = releaseDemosWebhook(() => ({
			github: fake.github,
			poster: {
				postCard: async (channel, card) => {
					cards.push({ at: channel, card });
					return THREAD;
				},
				postCardInThread: async (threadId, card) => {
					cards.push({ at: threadId, card });
				},
				post: async (threadId, markdown) => {
					posts.push({ threadId, markdown });
				},
			},
		}));
		return app.request(
			"https://agent.example.com/webhooks/release-demos",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Release-Demo-Signature": signature ?? sign(body),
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

	it("署名が違えば 401、schema に合わなければ 400 で断り、何も出さない", async () => {
		expect((await send(webhook(), "sha256=00")).status).toBe(401);
		expect((await send({ ...webhook(), kind: "other" })).status).toBe(400);
		expect((await send(webhook({ draft_id: "../x" }))).status).toBe(400);
		expect(cards).toEqual([]);
		expect(usageRows()).toEqual([]);
	});

	it("最初の下書きは紐付いたチャンネルにボタン付きのカードで出し、drafted で記録して usage を残す", async () => {
		const response = await send(webhook());
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: "posted" });
		expect(cards).toHaveLength(1);
		const [{ at, card }] = cards;
		expect(at).toEqual(CHANNEL);
		const text = JSON.stringify(card);
		expect(text).toContain("app v1.4.0 のデモ動画（下書き）");
		expect(text).toContain("注文の取り消しが画面からできるようになった");
		expect(text).toContain("撮影に失敗したので文字のカードで見せています");
		expect(text).toContain(`drafts/${DRAFT}/demo.mp4`);
		expect(buttons(card).map((button) => button.id)).toEqual([
			`${RELEASE_DEMO_ACTION_PREFIX}publish`,
			`${RELEASE_DEMO_ACTION_PREFIX}remake`,
			`${RELEASE_DEMO_ACTION_PREFIX}discard`,
		]);
		expect(statusOf()).toMatchObject({ status: "drafted", thread_id: THREAD });
		expect(usageRows()).toEqual([
			{
				source: "release-demo",
				repo: REPO,
				issue_number: null,
				thread_id: null,
				run_id: "9001",
			},
		]);
	});

	it("release_demos を止めたチャンネルにはカードを出さず、記録もしない", async () => {
		await settings.setChannelDisabledTools(CHANNEL, ["release_demos"], "admin");
		const response = await send(webhook());
		expect(await response.json()).toEqual({ status: "ignored" });
		expect(cards).toEqual([]);
		expect(statusOf()).toBeUndefined();
	});

	it("作り直した下書きは前のカードのスレッドに出し、前の下書きを discarding にして discard を dispatch する", async () => {
		await recordDraft({ status: "regenerating" });
		const response = await send(
			webhook({
				draft_id: REMADE,
				previous_draft_id: DRAFT,
			}),
		);
		expect(await response.json()).toEqual({ status: "posted" });
		expect(cards.map((posted) => posted.at)).toEqual([THREAD]);
		expect(statusOf(REMADE)).toMatchObject({
			status: "drafted",
			thread_id: THREAD,
		});
		expect(statusOf()).toMatchObject({
			status: "discarding",
			decided_by: "alice-gh",
		});
		expect(posts).toEqual([
			{
				threadId: THREAD,
				markdown: "作り直した下書きです。前の下書きは消します",
			},
		]);
		expect(dispatches()).toEqual([
			{
				method: "dispatchWorkflow",
				input: {
					repo: REPO,
					workflow: RELEASE_DEMO_WORKFLOW,
					inputs: { mode: "discard", draft_id: DRAFT },
				},
			},
		]);
	});

	it("published は公開の URL を記録してカードのスレッドに出し、discarded は黙って記録する", async () => {
		await recordDraft({ status: "publishing" });
		const urls = {
			video: "https://cdn.example.com/app/v1.4.0/demo.mp4",
			poster: "https://cdn.example.com/app/v1.4.0/poster.jpg",
			gif: "https://cdn.example.com/app/v1.4.0/demo.gif",
			manifest: "https://cdn.example.com/app/v1.4.0/manifest.json",
		};
		const published = await send(
			webhook({ kind: "published", mode: "publish", urls, usage: null }),
		);
		expect(await published.json()).toEqual({ status: "published" });
		expect(statusOf()).toMatchObject({
			status: "published",
			published_urls: JSON.stringify(urls),
		});
		expect(posts).toEqual([
			{
				threadId: THREAD,
				markdown: `公開しました。リリースノートにはこの URL を埋め込めます: ${urls.video}`,
			},
		]);

		await recordDraft({ draftId: REMADE, status: "discarding" });
		const discarded = await send(
			webhook({
				kind: "discarded",
				mode: "discard",
				draft_id: REMADE,
				usage: null,
			}),
		);
		expect(await discarded.json()).toEqual({ status: "discarded" });
		expect(statusOf(REMADE)).toMatchObject({ status: "discarded" });
		expect(posts).toHaveLength(1);
	});

	it("公開に失敗したら下書きに戻し、理由と run をスレッドに出す", async () => {
		await recordDraft({ status: "publishing" });
		const response = await send(
			webhook({
				kind: "failed",
				mode: "publish",
				error: "S3 refused the copy",
				usage: null,
			}),
		);
		expect(await response.json()).toEqual({ status: "reopened" });
		expect(statusOf()).toMatchObject({ status: "drafted", decided_by: null });
		expect(posts[0]?.markdown).toContain(
			"公開に失敗しました（S3 refused the copy）",
		);
		expect(posts[0]?.markdown).toContain(RUN_URL);
	});

	it("作り直しで見せる変更がなくなれば、前の下書きを drafted に戻して伝える", async () => {
		await recordDraft({ status: "regenerating" });
		const response = await send(
			webhook({
				kind: "no_changes",
				draft_id: "",
				previous_draft_id: DRAFT,
				script: { headline: "", scenes: [] },
				prs: [],
				fallbacks: [],
			}),
		);
		expect(await response.json()).toEqual({ status: "reopened" });
		expect(statusOf()).toMatchObject({ status: "drafted" });
		expect(posts[0]?.markdown).toContain("見せる変更がなくなりました");
	});

	it("最初の下書きの no_changes と failed はログに残すだけにする", async () => {
		for (const kind of ["no_changes", "failed"] as const) {
			const response = await send(
				webhook({
					kind,
					draft_id: "",
					script: null,
					prs: [],
					fallbacks: [],
					error: kind === "failed" ? "boom" : "",
				}),
			);
			expect(await response.json()).toEqual({ status: "logged" });
		}
		expect(cards).toEqual([]);
		expect(posts).toEqual([]);
	});
});

describe("デモのカードのボタン", () => {
	function press(
		kind: "publish" | "remake" | "discard",
		user: ChatUser = alice,
	) {
		const told: string[] = [];
		const threadPosts: string[] = [];
		const edited: CardElement[] = [];
		let subscribed = false;
		const event: ReleaseDemoActionEvent = {
			actionId: `${RELEASE_DEMO_ACTION_PREFIX}${kind}`,
			value: JSON.stringify({ kind, draft: DRAFT }),
			user: { userId: user.userId },
			threadId: THREAD,
			messageId: "1700000000.000001",
			adapter: {
				name: "slack",
				editMessage: async (_threadId, _messageId, card) => {
					edited.push(card);
				},
			},
			thread: {
				post: async (message) => {
					threadPosts.push(message);
				},
				postEphemeral: async (_user, message) => {
					told.push(message);
				},
				subscribe: async () => {
					subscribed = true;
				},
			},
		};
		return {
			event,
			told,
			threadPosts,
			edited,
			subscribed: () => subscribed,
		};
	}

	const deps = () => ({ store, github: fake.github, users: fakeUsers() });

	beforeEach(async () => {
		await recordDraft();
	});

	it("公開するは publishing にして publish を dispatch し、カードからボタンを外す", async () => {
		const { event, told, edited } = press("publish");
		expect(await handleReleaseDemoAction(event, deps(), "ja")).toBe(true);
		expect(statusOf()).toMatchObject({
			status: "publishing",
			decided_by: "alice-gh",
		});
		expect(dispatches()).toEqual([
			{
				method: "dispatchWorkflow",
				input: {
					repo: REPO,
					workflow: RELEASE_DEMO_WORKFLOW,
					inputs: { mode: "publish", draft_id: DRAFT },
				},
			},
		]);
		expect(told).toEqual([]);
		const [card] = edited;
		expect(buttons(card as CardElement)).toEqual([]);
		expect(JSON.stringify(card)).toContain("@alice-gh が公開を頼みました");
	});

	it("作り直すは remaking にしてスレッドを購読し、直したいところを聞く。dispatch はしない", async () => {
		const { event, threadPosts, subscribed } = press("remake");
		expect(await handleReleaseDemoAction(event, deps(), "ja")).toBe(true);
		expect(statusOf()).toMatchObject({ status: "remaking" });
		expect(subscribed()).toBe(true);
		expect(threadPosts[0]).toContain(
			"直したいところをこのスレッドに返信してください",
		);
		expect(dispatches()).toEqual([]);
	});

	it("caller が無ければ下書きに戻して押した人にだけ伝える", async () => {
		fake.missingWorkflows.add(`${REPO}/${RELEASE_DEMO_WORKFLOW}`);
		const { event, told, edited } = press("discard");
		expect(await handleReleaseDemoAction(event, deps(), "ja")).toBe(true);
		expect(statusOf()).toMatchObject({ status: "drafted", decided_by: null });
		expect(told[0]).toContain("release-demo.yml がありません");
		expect(edited).toEqual([]);
	});

	it("GitHub と連携していない人と、答え済みの下書きは押した人にだけ断る", async () => {
		const unregistered = press("publish", mallory);
		await handleReleaseDemoAction(unregistered.event, deps(), "ja");
		expect(unregistered.told).toHaveLength(1);
		expect(statusOf()).toMatchObject({ status: "drafted" });

		await handleReleaseDemoAction(press("publish").event, deps(), "ja");
		const again = press("discard");
		await handleReleaseDemoAction(again.event, deps(), "ja");
		expect(again.told).toEqual(["この下書きはすでに公開を頼まれています"]);
		expect(dispatches()).toHaveLength(1);
	});

	it("壊れた値や別のカードのボタンは読まない", () => {
		expect(parseReleaseDemoAction("proposal:adopt", "{}")).toBeNull();
		expect(
			parseReleaseDemoAction(
				`${RELEASE_DEMO_ACTION_PREFIX}publish`,
				JSON.stringify({ kind: "publish", draft: "nope" }),
			),
		).toBeNull();
	});
});

describe("release_demo", () => {
	const tool = () =>
		releaseDemoTool({
			store,
			github: fake.github,
			users: fakeUsers(),
			repo: REPO,
		});

	function context(threadId = THREAD, user: ChatUser = alice): ToolContext {
		return {
			env,
			threadId,
			user,
			files: [],
			locale: "ja",
			timeZone: "Asia/Tokyo",
		};
	}

	it("list はリポジトリの下書きを新しい順に返す", async () => {
		await recordDraft();
		const output = await tool().run({ operation: "list" }, context());
		expect(output).toMatchObject({
			repo: REPO,
			demos: [
				{
					draft_id: DRAFT,
					version: "v1.4.0",
					status: "drafted",
					scenes: ["注文を取り消す", "在庫がすぐ戻る"],
				},
			],
		});
	});

	it("create は範囲を渡して draft を dispatch し、オプションに読める ref は断る", async () => {
		await tool().run({ operation: "create", head: "v1.4.0" }, context());
		expect(dispatches()).toEqual([
			{
				method: "dispatchWorkflow",
				input: {
					repo: REPO,
					workflow: RELEASE_DEMO_WORKFLOW,
					inputs: { mode: "draft", base: "", head: "v1.4.0" },
				},
			},
		]);
		await expect(
			tool().run({ operation: "create", base: "--upload-pack=x" }, context()),
		).rejects.toBeInstanceOf(ToolError);
		await expect(
			tool().run({ operation: "create", base: "v1..v2" }, context()),
		).rejects.toBeInstanceOf(ToolError);
	});

	it("remake は draft_id を省けばカードのスレッドの下書きを、指示と範囲を付けて作り直す", async () => {
		await recordDraft({ status: "remaking" });
		const output = await tool().run(
			{ operation: "remake", instructions: "2 つ目のシーンを外して" },
			context(),
		);
		expect(output).toEqual({
			reply:
				"v1.4.0 のデモ動画を作り直しています。できたらカードのスレッドに新しい下書きを出します",
		});
		expect(statusOf()).toMatchObject({ status: "regenerating" });
		expect(dispatches()[0]?.input).toEqual({
			repo: REPO,
			workflow: RELEASE_DEMO_WORKFLOW,
			inputs: {
				mode: "draft",
				draft_id: DRAFT,
				instructions: "2 つ目のシーンを外して",
				base: "a".repeat(40),
				head: "b".repeat(40),
			},
		});
	});

	it("指示の無い remake、ほかの repo の下書き、カードでないスレッドは直せる誤りとして断る", async () => {
		await recordDraft();
		await expect(
			tool().run({ operation: "remake" }, context()),
		).rejects.toMatchObject({ final: false });
		await expect(
			releaseDemoTool({
				store,
				github: fake.github,
				users: fakeUsers(),
				repo: "acme/other",
			}).run({ operation: "publish", draft_id: DRAFT }, context()),
		).rejects.toMatchObject({ final: false });
		await expect(
			tool().run(
				{ operation: "publish" },
				context("slack:C1:1700000000.000999"),
			),
		).rejects.toMatchObject({ final: false });
		expect(dispatches()).toEqual([]);
	});

	it("GitHub が dispatch を断れば、下書きに戻して final で伝える", async () => {
		await recordDraft();
		fake.github.dispatchWorkflow = async () => {
			throw new GitHubError("dispatch", "権限がありません", 403, "403");
		};
		await expect(
			tool().run({ operation: "publish", draft_id: DRAFT }, context()),
		).rejects.toMatchObject({ final: true });
		expect(statusOf()).toMatchObject({ status: "drafted" });
	});
});
