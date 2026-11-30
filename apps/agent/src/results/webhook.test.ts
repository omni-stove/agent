import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type {
	Env,
	GitHubOperations,
	IssueRef,
	IssueThreadLink,
	ResultReceiver,
	WorkflowResultEnvelope,
} from "../types";
import type { IssueWorkerResult } from "./types";
import { resultsWebhook } from "./webhook";

const SECRET = "agent-secret";
const THREAD = "slack:C1:1700000000.000100";

let env: Env;
let sqlite: DatabaseSync;
let received: { issue: IssueThreadLink; envelope: WorkflowResultEnvelope }[];
let receiver: ResultReceiver;
let closing: Record<number, IssueRef[]>;
let github: Pick<GitHubOperations, "listClosingIssues">;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	env = { DB: d1.db, AGENT_WEBHOOK_SECRET: SECRET } as unknown as Env;
	received = [];
	receiver = {
		receiveResult: async (issue, envelope) => {
			received.push({ issue, envelope });
		},
	};
	closing = {};
	github = { listClosingIssues: async ({ pull }) => closing[pull] ?? [] };
	sqlite
		.prepare(
			"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES (?, 'omni-stove/agent', 3, 0, 0)",
		)
		.run(THREAD);
	sqlite
		.prepare(
			"INSERT INTO issue_links (repo, issue_number, thread_id, parent_issue_number, kind, created_at) VALUES ('omni-stove/agent', 4, ?, 3, 'child', 0), ('omni-stove/agent', 5, ?, 3, 'child', 0)",
		)
		.run(THREAD, THREAD);
});

const workerResult: IssueWorkerResult = {
	mode: "implementation",
	issue: 4,
	label: "implementation",
	pr: 7,
	needs_decision: {
		reason: "既存の画面をどうするか",
		options: [
			{ id: "replace", label: "置き換える", description: "古い画面は消す" },
		],
	},
};

const worker: WorkflowResultEnvelope = {
	kind: "issue-worker",
	repo: "omni-stove/agent",
	run_id: "123",
	run_url: "https://github.com/omni-stove/agent/actions/runs/123",
	job_result: "success",
	result: workerResult,
};

const ciGate: WorkflowResultEnvelope = {
	kind: "ci-gate",
	repo: "omni-stove/agent",
	run_id: "456",
	run_url: "https://github.com/omni-stove/agent/actions/runs/456",
	job_result: "success",
	result: { pr: 7, outcome: "autofix_given_up" },
};

function link(issueNumber: number): IssueThreadLink {
	return {
		repo: "omni-stove/agent",
		issueNumber,
		threadId: THREAD,
		parentIssueNumber: 3,
		kind: "child",
	};
}

function ref(number: number, repo = "omni-stove/agent"): IssueRef {
	return {
		repo: repo as IssueRef["repo"],
		number,
		url: `https://github.com/${repo}/issues/${number}`,
	};
}

function sign(body: string, secret = SECRET) {
	return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function post(body: string, headers: Record<string, string>) {
	return resultsWebhook(() => receiver, { githubFor: () => github }).request(
		"https://agent.example.com/webhooks/results",
		{ method: "POST", headers, body },
		env,
	);
}

function send(envelope: unknown) {
	const body = JSON.stringify(envelope);
	return post(body, { "X-Signature-256": sign(body) });
}

function runs() {
	return sqlite
		.prepare(
			"SELECT issue_number, workflow, run_id, status FROM runs ORDER BY id",
		)
		.all();
}

describe("POST /webhooks/results", () => {
	it("issue-worker の result を Issue のスレッドに渡し、run を running で記録する", async () => {
		const res = await send(worker);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(received).toEqual([{ issue: link(4), envelope: worker }]);
		expect(runs()).toEqual([
			{
				issue_number: 4,
				workflow: "issue-worker",
				run_id: "123",
				status: "running",
			},
		]);
	});

	it("同じ result が2度届いても run は1行のまま、どちらもスレッドに渡す", async () => {
		await send(worker);
		await send(worker);
		expect(runs()).toHaveLength(1);
		expect(received).toHaveLength(2);
	});

	it("result を返す前に落ちた issue-worker は、run ID で記録済みの Issue に渡す", async () => {
		sqlite.exec(
			"INSERT INTO runs (repo, issue_number, workflow, run_id, status, started_at) VALUES ('omni-stove/agent', 4, 'issue-worker', '123', 'running', 1)",
		);
		const failed = { ...worker, job_result: "failure", result: null };
		const res = await send(failed);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(received).toEqual([{ issue: link(4), envelope: failed }]);
	});

	it("result も記録済みの run も無い issue-worker は無視する", async () => {
		const res = await send({ ...worker, job_result: "failure", result: null });
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(runs()).toEqual([]);
	});

	it("CI Gate の result は PR が閉じる Issue のうち、スレッドのあるものごとに渡し、run は書かない", async () => {
		closing[7] = [ref(4), ref(99), ref(5), ref(4, "Omni-Stove/Agent")];
		const res = await send(ciGate);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(received).toEqual([
			{ issue: link(4), envelope: ciGate },
			{ issue: link(5), envelope: ciGate },
		]);
		expect(runs()).toEqual([]);
	});

	it.each([
		["PR が閉じる Issue にスレッドが無い", ciGate],
		["結果の無い", { ...ciGate, job_result: "failure", result: null }],
	])("%s CI Gate は無視する", async (_, envelope) => {
		closing[7] = [ref(99)];
		const res = await send(envelope);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(received).toEqual([]);
	});

	it("PR が閉じる Issue を引けなければ 500 を返す", async () => {
		github = {
			listClosingIssues: async () => {
				throw new Error("GitHub is down");
			},
		};
		const res = await send(ciGate);
		expect(res.status).toBe(500);
		expect(received).toEqual([]);
	});

	it.each([
		["知らない Issue", { ...worker, result: { ...workerResult, issue: 99 } }],
		["知らない repo", { ...worker, repo: "omni-stove/.github" }],
	])(
		"%s の result は 200 ignored を返し、run にも書かない",
		async (_, envelope) => {
			const res = await send(envelope);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ status: "ignored" });
			expect(received).toEqual([]);
			expect(runs()).toEqual([]);
		},
	);

	it.each([
		["署名が無い", undefined],
		["鍵が違う", (body: string) => sign(body, "other-secret")],
		["本文が違う", (body: string) => sign(`${body} `)],
	])("%s と 401 を返し、書かずに渡さない", async (_, signature) => {
		const body = JSON.stringify(worker);
		const value = typeof signature === "function" ? signature(body) : signature;
		const res = await post(
			body,
			value === undefined ? {} : { "X-Signature-256": value },
		);
		expect(res.status).toBe(401);
		expect(received).toEqual([]);
		expect(runs()).toEqual([]);
	});

	it("古い通知の署名ヘッダーでは通さない", async () => {
		const body = JSON.stringify(worker);
		const res = await post(body, { "X-Agent-Signature": sign(body) });
		expect(res.status).toBe(401);
	});

	it("AGENT_WEBHOOK_SECRET が未設定なら、空の鍵の署名も通さず 500 を返す", async () => {
		env = { ...env, AGENT_WEBHOOK_SECRET: "" };
		const body = JSON.stringify(worker);
		const res = await post(body, { "X-Signature-256": sign(body, "") });
		expect(res.status).toBe(500);
		expect(received).toEqual([]);
	});

	it("JSON でない本文は 400 を返す", async () => {
		const res = await post("{", { "X-Signature-256": sign("{") });
		expect(res.status).toBe(400);
	});

	it.each<[string, unknown, string]>([
		["封筒の項目が足りない", { ...worker, run_url: undefined }, "/:"],
		["result が文字列のまま", { ...worker, result: "{}" }, "/result:"],
		[
			"issue-worker の result の mode が違う",
			{ ...worker, result: { ...workerResult, mode: "deploy" } },
			"/result/mode:",
		],
		[
			"issue-worker の result に古い通知の resume_label がある",
			{
				...worker,
				result: {
					mode: "bug",
					issue: 4,
					label: "bug",
					needs_decision: {
						reason: "r",
						options: [{ id: "a", label: "A", description: "" }],
						resume_label: "bug",
					},
				},
			},
			"/result/needs_decision/resume_label:",
		],
		[
			"CI Gate の result の outcome が違う",
			{ ...ciGate, result: { pr: 7, outcome: "cancelled" } },
			"/result/outcome:",
		],
		[
			"issue-worker の封筒に CI Gate の result が入っている",
			{ ...worker, result: { pr: 7, outcome: "merged" } },
			"/result",
		],
	])("%s本文は 400 を返し、違反の場所を示す", async (_, envelope, pointer) => {
		const res = await send(envelope);
		expect(res.status).toBe(400);
		const json = (await res.json()) as { errors: string[] };
		expect(json.errors.length).toBeGreaterThan(0);
		expect(json.errors.some((error) => error.startsWith(pointer))).toBe(true);
		expect(received).toEqual([]);
		expect(runs()).toEqual([]);
	});

	it("受けない kind の封筒は 400 を返す", async () => {
		const res = await send({ ...worker, kind: "unblock", result: {} });
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({
			error: "the agent does not take results of kind unblock",
		});
		expect(received).toEqual([]);
	});

	it("スレッドが受け取れなければ 500 を返し、送り直しても run は1行のまま", async () => {
		receiver = {
			receiveResult: async () => {
				throw new Error("agent is down");
			},
		};
		expect((await send(worker)).status).toBe(500);
		receiver = { receiveResult: async () => {} };
		expect((await send(worker)).status).toBe(200);
		expect(runs()).toHaveLength(1);
	});

	it("run を書けなければ 500 を返し、スレッドには渡さない", async () => {
		const body = JSON.stringify(worker);
		const failing = async () => {
			throw new Error("D1 is down");
		};
		const res = await resultsWebhook(() => receiver, {
			githubFor: () => github,
			ledgerFor: () => ({
				expect: failing,
				start: failing,
				finish: failing,
				find: failing,
				active: failing,
				activeCount: failing,
				markStalled: failing,
			}),
		}).request(
			"https://agent.example.com/webhooks/results",
			{ method: "POST", headers: { "X-Signature-256": sign(body) }, body },
			env,
		);
		expect(res.status).toBe(500);
		expect(received).toEqual([]);
	});
});
