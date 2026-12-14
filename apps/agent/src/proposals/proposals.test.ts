import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CardElement } from "chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatChannel } from "../channels/resolver";
import { D1ChannelBindings } from "../channels/store";
import { fakeD1 } from "../d1.test-helper";
import { GitHubError } from "../github/errors";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	mallory,
} from "../questions/thread.test-helper";
import { D1SettingsStore } from "../settings/store";
import type { ChannelBinding, Env, RepoName } from "../types";
import { handleProposalAction, type ProposalActionEvent } from "./actions";
import {
	PROPOSAL_ACTION_PREFIX,
	parseProposalAction,
	proposalSummary,
} from "./card";
import { dispatchProposers, PROPOSER_WORKFLOW } from "./dispatch";
import { EXPIRY_COMMENT, expireProposals } from "./expire";
import { D1ProposalStore, PROPOSAL_EXPIRY_MS } from "./store";
import type { ProposerWebhook } from "./types";
import {
	d1ProposalsWebhookStores,
	type ProposalCardPoster,
	type ProposalsWebhookStores,
	proposalsWebhook,
} from "./webhook";

const SECRET = "webhook-secret";
const REPO: RepoName = "omni-stove/agent";
const CHANNEL: ChatChannel = { platform: "slack", channelId: "C1" };
const NOW = Date.UTC(2026, 11, 14, 23, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

let sqlite: DatabaseSync;
let db: D1Database;
let env: Env;
let fake: ReturnType<typeof fakeGitHubOperations>;
let store: D1ProposalStore;
let settings: D1SettingsStore;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	db = d1.db;
	env = { DB: db, AGENT_WEBHOOK_SECRET: SECRET } as unknown as Env;
	fake = fakeGitHubOperations();
	let opened = 10;
	fake.github.createIssue = async (input) => {
		fake.calls.push({ method: "createIssue", input });
		opened += 1;
		fake.issues.set(`${input.repo}#${opened}`, {
			state: "open",
			closeReason: null,
			labels: [...input.labels],
			title: input.title,
			body: input.body,
		});
		return {
			repo: input.repo,
			number: opened,
			url: `https://github.com/${input.repo}/issues/${opened}`,
		};
	};
	store = new D1ProposalStore(db, () => NOW);
	settings = new D1SettingsStore(db, () => NOW);
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
});

function binding(
	repo: string,
	channelId: string,
	extra: Partial<ChannelBinding> = {},
): ChannelBinding {
	return { platform: "slack", channelId, repo, ...extra };
}

function insertProposal(values: {
	repo?: string;
	issue: number;
	status?: string;
	createdAt?: number;
	decidedAt?: number;
	threadId?: string;
}) {
	const status = values.status ?? "proposed";
	sqlite
		.prepare(
			"INSERT INTO proposals (repo, issue_number, platform, channel_id, thread_id, status, created_at, decided_at, decided_by) VALUES (?, ?, 'slack', 'C1', ?, ?, ?, ?, ?)",
		)
		.run(
			values.repo ?? REPO,
			values.issue,
			values.threadId ?? `slack:C1:1700000000.00000${values.issue}`,
			status,
			values.createdAt ?? NOW,
			status === "proposed" ? null : (values.decidedAt ?? NOW),
			status === "proposed" || status === "expired" ? null : "bob-gh",
		);
}

function statusOf(issue: number, repo: string = REPO) {
	return sqlite
		.prepare(
			"SELECT status, decided_by FROM proposals WHERE repo = ? AND issue_number = ?",
		)
		.get(repo, issue);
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

function buttons(card: CardElement): CardButton[] {
	const found: CardButton[] = [];
	walk(card, (node) => {
		if (node.type === "button") {
			found.push(node as unknown as CardButton);
		}
	});
	return found;
}

function cardText(card: CardElement): string {
	return JSON.stringify(card);
}

describe("D1ProposalStore.findByThread", () => {
	it("カードのスレッドから提案を引き、提案のカードでないスレッドには null を返す", async () => {
		insertProposal({ issue: 3, threadId: "slack:C1:1700000000.000300" });
		insertProposal({
			issue: 4,
			status: "rejecting",
			threadId: "slack:C1:1700000000.000400",
		});
		await expect(
			store.findByThread("slack:C1:1700000000.000400"),
		).resolves.toMatchObject({
			repo: REPO,
			issueNumber: 4,
			status: "rejecting",
			decidedBy: "bob-gh",
		});
		await expect(
			store.findByThread("slack:C1:1700000000.000999"),
		).resolves.toBeNull();
	});
});

describe("dispatchProposers", () => {
	it("紐付いた repo ごとに1回だけ proposer.yml を dispatch する", async () => {
		const report = await dispatchProposers({
			github: fake.github,
			channels: [
				binding(REPO, "C1"),
				binding("Omni-Stove/Agent", "C2"),
				binding("omni-stove/shooter", "C3"),
			],
			settings,
			store,
		});
		expect(report.dispatched).toEqual([REPO, "omni-stove/shooter"]);
		expect(
			fake.calls.filter((call) => call.method === "dispatchWorkflow"),
		).toEqual([
			{
				method: "dispatchWorkflow",
				input: { repo: REPO, workflow: PROPOSER_WORKFLOW, inputs: {} },
			},
			{
				method: "dispatchWorkflow",
				input: {
					repo: "omni-stove/shooter",
					workflow: PROPOSER_WORKFLOW,
					inputs: {},
				},
			},
		]);
	});

	it("proposals を止めたチャンネルだけに紐付いた repo は飛ばし、ほかのチャンネルが受けるなら出す", async () => {
		await settings.setChannelDisabledTools(
			{ platform: "slack", channelId: "C1" },
			["proposals"],
			"admin",
		);
		await settings.setChannelDisabledTools(
			{ platform: "slack", channelId: "C3" },
			["proposals"],
			"admin",
		);
		const report = await dispatchProposers({
			github: fake.github,
			channels: [
				binding(REPO, "C1"),
				binding("omni-stove/shooter", "C2"),
				binding("omni-stove/shooter", "C3"),
			],
			settings,
			store,
		});
		expect(report.disabled).toEqual([REPO]);
		expect(report.dispatched).toEqual(["omni-stove/shooter"]);
	});

	it("全体で proposals を止めていれば、チャンネルに自分の設定が無い repo は飛ばす", async () => {
		await settings.setDisabledTools("everywhere", ["proposals"], "admin");
		const report = await dispatchProposers({
			github: fake.github,
			channels: [binding(REPO, "C1")],
			settings,
			store,
		});
		expect(report).toMatchObject({ disabled: [REPO], dispatched: [] });
	});

	it("返事のない提案が3件ある repo は飛ばし、答えた提案は数えない", async () => {
		insertProposal({ issue: 1 });
		insertProposal({ issue: 2, repo: "Omni-Stove/Agent" });
		insertProposal({ issue: 3 });
		insertProposal({ issue: 4, repo: "omni-stove/shooter" });
		insertProposal({ issue: 5, repo: "omni-stove/shooter" });
		insertProposal({ issue: 6, repo: "omni-stove/shooter", status: "adopted" });
		const report = await dispatchProposers({
			github: fake.github,
			channels: [binding(REPO, "C1"), binding("omni-stove/shooter", "C2")],
			settings,
			store,
		});
		expect(report.full).toEqual([REPO]);
		expect(report.dispatched).toEqual(["omni-stove/shooter"]);
	});

	it("理由待ちの rejecting も返事のない提案として数える", async () => {
		insertProposal({ issue: 1 });
		insertProposal({ issue: 2, status: "rejecting" });
		insertProposal({ issue: 3, status: "rejecting" });
		const report = await dispatchProposers({
			github: fake.github,
			channels: [binding(REPO, "C1")],
			settings,
			store,
		});
		expect(report.full).toEqual([REPO]);
	});

	it("caller の無い repo はログに残して飛ばし、失敗した repo があってもほかの repo は出す", async () => {
		fake.missingWorkflows.add(`${REPO}/${PROPOSER_WORKFLOW}`);
		const dispatch = fake.github.dispatchWorkflow;
		fake.github.dispatchWorkflow = async (input) => {
			if (input.repo === "omni-stove/broken") {
				throw new GitHubError("dispatch", "失敗しました", 500, "500");
			}
			return dispatch(input);
		};
		const report = await dispatchProposers({
			github: fake.github,
			channels: [
				binding(REPO, "C1"),
				binding("omni-stove/broken", "C2"),
				binding("omni-stove/shooter", "C3"),
			],
			settings,
			store,
		});
		expect(report).toEqual({
			dispatched: ["omni-stove/shooter"],
			disabled: [],
			full: [],
			noWorkflow: [REPO],
			failed: ["omni-stove/broken"],
		});
		expect(console.warn).toHaveBeenCalledWith(
			expect.stringContaining(`${REPO} has no ${PROPOSER_WORKFLOW}`),
		);
	});
});

describe("POST /webhooks/proposals", () => {
	const succeeded: ProposerWebhook = {
		repo: REPO,
		run_id: "7001",
		run_url: "https://github.com/omni-stove/agent/actions/runs/7001",
		status: "succeeded",
		proposals: [
			{
				title: "通知の再送をまとめる",
				body: "## 何を\n\n失敗した通知を 1 回の再送にまとめる。\n\n## なぜ\n\n同じ通知が何度も届くため。",
				files: ["apps/agent/src/notify/runs.ts"],
			},
			{
				title: "ログに run の URL を足す",
				body: "失敗のログから run を辿れるようにする。",
				files: [],
			},
		],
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
	};

	let posted: { channel: ChatChannel; card: CardElement }[];
	let retracted: { channel: ChatChannel; messageId: string }[];

	beforeEach(async () => {
		posted = [];
		retracted = [];
		sqlite.prepare("DELETE FROM channel_bindings WHERE repo = ?").run(REPO);
		await new D1ChannelBindings(db, () => NOW).bind({
			channel: CHANNEL,
			repo: REPO,
			actor: "admin",
		});
	});

	function sign(body: string, secret = SECRET) {
		return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
	}

	const poster: ProposalCardPoster = {
		post: async (channel, card) => {
			posted.push({ channel, card });
			const messageId = `1700000000.00000${posted.length}`;
			return {
				threadId: `slack:${channel.channelId}:${messageId}`,
				messageId,
			};
		},
		retract: async (channel, messageId) => {
			retracted.push({ channel, messageId });
		},
	};

	function post(
		body: string,
		signature?: string,
		storesFor: (env: Env) => ProposalsWebhookStores = d1ProposalsWebhookStores,
	) {
		const headers: Record<string, string> = {
			"Content-Type": "application/json",
		};
		if (signature !== undefined) {
			headers["X-Proposer-Signature"] = signature;
		}
		const app = proposalsWebhook(
			() => ({ github: fake.github, poster }),
			storesFor,
		);
		return app.request(
			"https://agent.example.com/webhooks/proposals",
			{ method: "POST", headers, body },
			env,
		);
	}

	it("署名が無いか違えば 401 で断り、何もしない", async () => {
		const body = JSON.stringify(succeeded);
		expect((await post(body)).status).toBe(401);
		expect((await post(body, sign(body, "other-secret"))).status).toBe(401);
		expect((await post(body, sign(`${body} `))).status).toBe(401);
		expect(fake.calls).toEqual([]);
		expect(posted).toEqual([]);
	});

	it("schema に合わない本文は 400 で違反を返し、何もしない", async () => {
		const body = JSON.stringify({
			...succeeded,
			proposals: [{ title: "題だけ" }],
		});
		const res = await post(body, sign(body));
		expect(res.status).toBe(400);
		const answer = (await res.json()) as { errors: string[] };
		expect(answer.errors).toEqual(
			expect.arrayContaining([
				"/proposals/0: must have property body",
				"/proposals/0: must have property files",
			]),
		);
		expect(fake.calls).toEqual([]);
		expect(posted).toEqual([]);
	});

	it("owner/name でない repo は 400 で断る", async () => {
		const body = JSON.stringify({ ...succeeded, repo: "agent" });
		expect((await post(body, sign(body))).status).toBe(400);
		expect(fake.calls).toEqual([]);
	});

	it("提案ごとに proposal ラベルの親 Issue を planning なしで立て、カードを出し、記録してスレッドを Issue に紐付ける", async () => {
		const body = JSON.stringify(succeeded);
		const res = await post(body, sign(body));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			status: "posted",
			posted: 2,
			failed: 0,
			skipped: 0,
		});

		const created = fake.calls
			.filter((call) => call.method === "createIssue")
			.map((call) => call.input as { title: string; labels: string[] });
		expect(created.map(({ title, labels }) => ({ title, labels }))).toEqual([
			{ title: "通知の再送をまとめる", labels: ["proposal"] },
			{ title: "ログに run の URL を足す", labels: ["proposal"] },
		]);

		expect(posted.map((each) => each.channel)).toEqual([CHANNEL, CHANNEL]);
		const [first] = posted;
		expect(first?.card).toMatchObject({ title: "通知の再送をまとめる" });
		expect(cardText(first?.card as CardElement)).toContain(
			"https://github.com/omni-stove/agent/issues/11",
		);
		expect(cardText(first?.card as CardElement)).toContain(
			"失敗した通知を 1 回の再送にまとめる。",
		);
		const values = buttons(first?.card as CardElement).map((button) => ({
			label: button.label,
			payload: parseProposalAction(button.id, button.value),
		}));
		expect(values).toEqual([
			{ label: "採用", payload: { kind: "adopt", repo: REPO, issue: 11 } },
			{ label: "不採用", payload: { kind: "reject", repo: REPO, issue: 11 } },
		]);

		expect(
			sqlite
				.prepare(
					"SELECT repo, issue_number, platform, channel_id, thread_id, status FROM proposals ORDER BY issue_number",
				)
				.all(),
		).toEqual([
			{
				repo: REPO,
				issue_number: 11,
				platform: "slack",
				channel_id: "C1",
				thread_id: "slack:C1:1700000000.000001",
				status: "proposed",
			},
			{
				repo: REPO,
				issue_number: 12,
				platform: "slack",
				channel_id: "C1",
				thread_id: "slack:C1:1700000000.000002",
				status: "proposed",
			},
		]);
		expect(
			sqlite
				.prepare(
					"SELECT thread_id, repo, issue_number FROM threads ORDER BY issue_number",
				)
				.all(),
		).toEqual([
			{
				thread_id: "slack:C1:1700000000.000001",
				repo: REPO,
				issue_number: 11,
			},
			{
				thread_id: "slack:C1:1700000000.000002",
				repo: REPO,
				issue_number: 12,
			},
		]);

		const issue = fake.issues.get(`${REPO}#11`);
		expect(issue?.body).toContain("失敗した通知を 1 回の再送にまとめる。");
		expect(issue?.body).toContain("- `apps/agent/src/notify/runs.ts`");
		expect(issue?.body).toContain(
			"依頼のスレッド: https://slack.com/archives/C1/p1700000000000001",
		);
		expect(issue?.body).not.toContain(succeeded.run_url);

		expect(
			sqlite
				.prepare(
					"SELECT source, thread_id, repo, issue_number, run_id, input_tokens, cost_usd FROM llm_usage",
				)
				.all(),
		).toEqual([
			{
				source: "proposer",
				thread_id: null,
				repo: REPO,
				issue_number: null,
				run_id: "7001",
				input_tokens: 1000,
				cost_usd: 0.25,
			},
		]);
	});

	it("カードを出せなかった提案は Issue を not planned で閉じ、ほかの提案は続けて出す", async () => {
		const body = JSON.stringify(succeeded);
		const app = proposalsWebhook(() => ({
			github: fake.github,
			poster: {
				post: async (channel, card) => {
					if (posted.length === 0) {
						posted.push({ channel, card });
						throw new Error("Slack is down");
					}
					posted.push({ channel, card });
					return {
						threadId: "slack:C1:1700000000.000002",
						messageId: "1700000000.000002",
					};
				},
				retract: poster.retract,
			},
		}));
		const res = await app.request(
			"https://agent.example.com/webhooks/proposals",
			{
				method: "POST",
				headers: { "X-Proposer-Signature": sign(body) },
				body,
			},
			env,
		);
		expect(await res.json()).toEqual({
			status: "posted",
			posted: 1,
			failed: 1,
			skipped: 0,
		});
		expect(fake.issues.get(`${REPO}#11`)).toMatchObject({
			state: "closed",
			closeReason: "not_planned",
		});
		expect(sqlite.prepare("SELECT issue_number FROM proposals").all()).toEqual([
			{ issue_number: 12 },
		]);
	});

	it("失敗した run はログに残すだけで、Issue もカードも出さない", async () => {
		const failed: ProposerWebhook = {
			...succeeded,
			status: "failed",
			proposals: [],
			error: "timeout",
		};
		const body = JSON.stringify(failed);
		const res = await post(body, sign(body));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "failed" });
		expect(fake.calls).toEqual([]);
		expect(posted).toEqual([]);
		expect(console.warn).toHaveBeenCalledWith(
			expect.stringContaining("timeout"),
		);
		expect(sqlite.prepare("SELECT source FROM llm_usage").all()).toEqual([
			{ source: "proposer" },
		]);
	});

	it("repo に紐付いたチャンネルがすべて proposals を止めていれば何も出さない", async () => {
		await settings.setChannelDisabledTools(CHANNEL, ["proposals"], "admin");
		const body = JSON.stringify(succeeded);
		const res = await post(body, sign(body));
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(fake.calls).toEqual([]);
		expect(posted).toEqual([]);
	});

	it("同じ run の結果を 2 度受けても、Issue もカードも usage も増やさない", async () => {
		const body = JSON.stringify(succeeded);
		expect(await (await post(body, sign(body))).json()).toMatchObject({
			status: "posted",
			posted: 2,
		});
		const again = JSON.stringify({
			...succeeded,
			repo: "Omni-Stove/Agent",
		});
		const res = await post(again, sign(again));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "duplicate" });
		expect(
			fake.calls.filter((call) => call.method === "createIssue"),
		).toHaveLength(2);
		expect(posted).toHaveLength(2);
		expect(sqlite.prepare("SELECT issue_number FROM proposals").all()).toEqual([
			{ issue_number: 11 },
			{ issue_number: 12 },
		]);
		expect(sqlite.prepare("SELECT source FROM llm_usage").all()).toEqual([
			{ source: "proposer" },
		]);
	});

	it("別の run の結果は重複とみなさない", async () => {
		const body = JSON.stringify(succeeded);
		await post(body, sign(body));
		const next = JSON.stringify({ ...succeeded, run_id: "7002" });
		expect(await (await post(next, sign(next))).json()).toMatchObject({
			status: "posted",
		});
	});

	it("返事のない提案が上限に達している repo に届いた提案は、Issue にもカードにもしない", async () => {
		insertProposal({ issue: 1 });
		insertProposal({ issue: 2, status: "rejecting" });
		insertProposal({ issue: 3 });
		const body = JSON.stringify(succeeded);
		const res = await post(body, sign(body));
		expect(await res.json()).toEqual({
			status: "posted",
			posted: 0,
			failed: 0,
			skipped: 2,
		});
		expect(fake.calls).toEqual([]);
		expect(posted).toEqual([]);
	});

	it("上限までの残りの数だけ提案を出し、残りは出さない", async () => {
		insertProposal({ issue: 1 });
		insertProposal({ issue: 2 });
		const body = JSON.stringify(succeeded);
		const res = await post(body, sign(body));
		expect(await res.json()).toEqual({
			status: "posted",
			posted: 1,
			failed: 0,
			skipped: 1,
		});
		expect(posted).toHaveLength(1);
		expect(
			fake.calls
				.filter((call) => call.method === "createIssue")
				.map((call) => (call.input as { title: string }).title),
		).toEqual(["通知の再送をまとめる"]);
	});

	it("記録できなかった提案はカードを取り下げ、Issue を not planned で閉じる", async () => {
		const body = JSON.stringify({
			...succeeded,
			proposals: [succeeded.proposals[0]],
		});
		const res = await post(body, sign(body), (env) => {
			const stores = d1ProposalsWebhookStores(env);
			return {
				...stores,
				proposals: {
					unansweredCount: (repo) => stores.proposals.unansweredCount(repo),
					record: async () => {
						throw new Error("D1 is down");
					},
				},
			};
		});
		expect(await res.json()).toEqual({
			status: "posted",
			posted: 0,
			failed: 1,
			skipped: 0,
		});
		expect(retracted).toEqual([
			{ channel: CHANNEL, messageId: "1700000000.000001" },
		]);
		expect(fake.issues.get(`${REPO}#11`)).toMatchObject({
			state: "closed",
			closeReason: "not_planned",
		});
		expect(sqlite.prepare("SELECT thread_id FROM threads").all()).toEqual([]);
	});

	it("チャンネルを読めず 500 で返した run は、送り直しを受ける", async () => {
		const body = JSON.stringify(succeeded);
		const failing = await post(body, sign(body), (env) => ({
			...d1ProposalsWebhookStores(env),
			channels: {
				load: async () => {
					throw new Error("D1 is down");
				},
			},
		}));
		expect(failing.status).toBe(500);
		expect(await (await post(body, sign(body))).json()).toMatchObject({
			status: "posted",
			posted: 2,
		});
	});
});

describe("提案のカードのボタン", () => {
	const THREAD = "slack:C1:1700000000.000011";

	beforeEach(() => {
		insertProposal({ issue: 11, threadId: THREAD });
		fake.issues.set(`${REPO}#11`, {
			state: "open",
			closeReason: null,
			labels: ["proposal"],
			title: "通知の再送をまとめる",
			body: "失敗した通知を 1 回の再送にまとめる。\n\n---\n\n依頼のスレッド: https://slack.com/archives/C1/p1700000000000011\n",
		});
	});

	function press(
		kind: "adopt" | "reject",
		user = alice,
		threadId = THREAD,
	): {
		event: ProposalActionEvent;
		told: string[];
		posts: string[];
		edited: CardElement[];
		subscribed: () => boolean;
	} {
		const told: string[] = [];
		const posts: string[] = [];
		const edited: CardElement[] = [];
		let subscribed = false;
		const event: ProposalActionEvent = {
			actionId: `${PROPOSAL_ACTION_PREFIX}${kind}`,
			value: JSON.stringify({ kind, repo: REPO, issue: 11 }),
			user: { userId: user.userId },
			threadId,
			messageId: "1700000000.000011",
			adapter: {
				name: "slack",
				editMessage: async (_threadId, _messageId, card) => {
					edited.push(card);
				},
			},
			thread: {
				post: async (message) => {
					posts.push(message);
				},
				postEphemeral: async (_user, message) => {
					told.push(message);
				},
				subscribe: async () => {
					subscribed = true;
				},
			},
		};
		return { event, told, posts, edited, subscribed: () => subscribed };
	}

	const deps = () => ({ store, github: fake.github, users: fakeUsers() });

	it("採用は LLM を通さずに planning ラベルを付け、押した人の GitHub login で adopted にする", async () => {
		const { event, told, edited } = press("adopt");
		expect(await handleProposalAction(event, deps(), "ja")).toBe(true);
		expect(fake.calls).toContainEqual({
			method: "addLabels",
			input: { repo: REPO, issue: 11, labels: ["planning"] },
		});
		expect(statusOf(11)).toEqual({ status: "adopted", decided_by: "alice-gh" });
		expect(told).toEqual([]);
		const [card] = edited;
		expect(buttons(card as CardElement)).toEqual([]);
		expect(cardText(card as CardElement)).toContain("@alice-gh が採用しました");
	});

	it("不採用は rejecting にし、カードのスレッドを購読して理由の返信を頼む", async () => {
		const { event, posts, edited, subscribed } = press("reject");
		expect(await handleProposalAction(event, deps(), "ja")).toBe(true);
		expect(statusOf(11)).toEqual({
			status: "rejecting",
			decided_by: "alice-gh",
		});
		expect(fake.calls.map((call) => call.method)).not.toContain("addLabels");
		expect(subscribed()).toBe(true);
		expect(posts).toHaveLength(1);
		expect(posts[0]).toContain(
			"<@U1> 不採用の理由をこのスレッドに返信してください",
		);
		expect(buttons(edited[0] as CardElement)).toEqual([]);
	});

	it("カードのスレッドでない所から押された不採用は、購読せずカードだけで理由を頼む", async () => {
		const { event, posts, edited, subscribed } = press(
			"reject",
			alice,
			"slack:C1:",
		);
		await handleProposalAction(event, deps(), "ja");
		expect(statusOf(11)).toMatchObject({ status: "rejecting" });
		expect(subscribed()).toBe(false);
		expect(posts).toEqual([]);
		expect(cardText(edited[0] as CardElement)).toContain(
			"理由をこのカードのスレッドに返信してください",
		);
	});

	it("GitHub を登録していない人の押下は本人にだけ断り、何も変えない", async () => {
		const { event, told, edited } = press("adopt", mallory);
		await handleProposalAction(event, deps(), "ja");
		expect(told).toHaveLength(1);
		expect(statusOf(11)).toEqual({ status: "proposed", decided_by: null });
		expect(fake.calls.map((call) => call.method)).not.toContain("addLabels");
		expect(edited).toEqual([]);
	});

	it("答えた提案をもう一度押すと本人にだけそう伝え、ラベルを付け直さない", async () => {
		await handleProposalAction(press("reject").event, deps(), "ja");
		const { event, told } = press("adopt");
		await handleProposalAction(event, deps(), "ja");
		expect(told).toEqual(["この提案はすでに不採用にされ、理由を待っています"]);
		expect(statusOf(11)).toMatchObject({ status: "rejecting" });
		expect(fake.calls.map((call) => call.method)).not.toContain("addLabels");
	});

	it("GitHub がラベルを断れば proposed に戻し、本人に理由を伝える", async () => {
		fake.github.addLabels = async () => {
			throw new GitHubError(
				"ラベルの追加",
				"ラベルの追加に失敗しました",
				403,
				"403",
			);
		};
		const { event, told } = press("adopt");
		await handleProposalAction(event, deps(), "ja");
		expect(statusOf(11)).toEqual({ status: "proposed", decided_by: null });
		expect(told).toEqual([
			"採用できませんでした（ラベルの追加に失敗しました）。もう一度押してください",
		]);
	});

	it("提案のカードのボタンでなければ扱わない", async () => {
		const { event } = press("adopt");
		expect(
			await handleProposalAction(
				{ ...event, actionId: "calendar_change:confirm" },
				deps(),
				"ja",
			),
		).toBe(false);
		expect(
			parseProposalAction(`${PROPOSAL_ACTION_PREFIX}adopt`, '{"kind":"adopt"}'),
		).toBeNull();
	});
});

describe("expireProposals", () => {
	it("7 日 proposed のままの提案を未判断とコメントして not planned で閉じ、expired にする", async () => {
		insertProposal({ issue: 11, createdAt: NOW - PROPOSAL_EXPIRY_MS - 1 });
		insertProposal({ issue: 12, createdAt: NOW - 6 * DAY_MS });
		insertProposal({
			issue: 13,
			createdAt: NOW - 30 * DAY_MS,
			decidedAt: NOW - DAY_MS,
			status: "rejecting",
		});
		insertProposal({
			issue: 14,
			createdAt: NOW - 30 * DAY_MS,
			status: "rejected",
		});
		const report = await expireProposals({
			github: fake.github,
			store,
			now: () => NOW,
		});
		expect(report).toEqual({
			expired: [{ repo: REPO, issueNumber: 11 }],
			failed: [],
		});
		expect(fake.calls).toEqual([
			{
				method: "commentOnIssue",
				input: { repo: REPO, issue: 11, body: EXPIRY_COMMENT },
			},
			{
				method: "closeIssue",
				input: { repo: REPO, issue: 11, reason: "not_planned" },
			},
		]);
		expect(statusOf(11)).toEqual({ status: "expired", decided_by: null });
		expect(statusOf(12)).toMatchObject({ status: "proposed" });
		expect(statusOf(13)).toMatchObject({ status: "rejecting" });
		expect(statusOf(14)).toMatchObject({ status: "rejected" });
	});

	it("不採用を押して 7 日理由の来ない rejecting の提案も閉じ、誰が決めたかを外して expired にする", async () => {
		insertProposal({
			issue: 11,
			createdAt: NOW - 9 * DAY_MS,
			decidedAt: NOW - PROPOSAL_EXPIRY_MS - 1,
			status: "rejecting",
		});
		const report = await expireProposals({
			github: fake.github,
			store,
			now: () => NOW,
		});
		expect(report).toEqual({
			expired: [{ repo: REPO, issueNumber: 11 }],
			failed: [],
		});
		expect(fake.calls).toEqual([
			{
				method: "commentOnIssue",
				input: { repo: REPO, issue: 11, body: EXPIRY_COMMENT },
			},
			{
				method: "closeIssue",
				input: { repo: REPO, issue: 11, reason: "not_planned" },
			},
		]);
		expect(statusOf(11)).toEqual({ status: "expired", decided_by: null });
	});

	it("閉じられなかった rejecting の提案は、押した人と時刻ごと rejecting に戻す", async () => {
		const decidedAt = NOW - 8 * DAY_MS;
		insertProposal({
			issue: 11,
			createdAt: NOW - 9 * DAY_MS,
			decidedAt,
			status: "rejecting",
		});
		fake.github.closeIssue = async () => {
			throw new GitHubError("close", "失敗しました", 500, "500");
		};
		const report = await expireProposals({
			github: fake.github,
			store,
			now: () => NOW,
		});
		expect(report.failed).toEqual([{ repo: REPO, issueNumber: 11 }]);
		expect(
			sqlite
				.prepare(
					"SELECT status, decided_at, decided_by FROM proposals WHERE issue_number = 11",
				)
				.get(),
		).toEqual({
			status: "rejecting",
			decided_at: decidedAt,
			decided_by: "bob-gh",
		});
	});

	it("閉じられなかった提案は proposed に戻し、ほかの提案は閉じる", async () => {
		insertProposal({ issue: 11, createdAt: NOW - 8 * DAY_MS });
		insertProposal({ issue: 12, createdAt: NOW - 8 * DAY_MS });
		const close = fake.github.closeIssue;
		fake.github.closeIssue = async (input) => {
			if (input.issue === 11) {
				throw new GitHubError("close", "失敗しました", 500, "500");
			}
			return close(input);
		};
		const report = await expireProposals({
			github: fake.github,
			store,
			now: () => NOW,
		});
		expect(report).toEqual({
			expired: [{ repo: REPO, issueNumber: 12 }],
			failed: [{ repo: REPO, issueNumber: 11 }],
		});
		expect(statusOf(11)).toEqual({ status: "proposed", decided_by: null });
		expect(statusOf(12)).toMatchObject({ status: "expired" });
	});
});

describe("proposalSummary", () => {
	it("見出しを飛ばした最初の段落を1行にし、長ければ切る", () => {
		expect(
			proposalSummary("## 何を\n\n通知を\nまとめる。\n\n## なぜ\n\n重い"),
		).toBe("通知を まとめる。");
		expect(proposalSummary("<script> を消す")).toBe("＜script＞ を消す");
		const long = proposalSummary("あ".repeat(400));
		expect([...long]).toHaveLength(280);
		expect(long.endsWith("…")).toBe(true);
	});
});
