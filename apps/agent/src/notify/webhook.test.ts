import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { Env, IssueThreadLink, NotificationReceiver } from "../types";
import type { AgentNotify } from "./types";
import { notifyWebhook } from "./webhook";

const SECRET = "webhook-secret";
const THREAD = "slack:C1:1700000000.000100";

let env: Env;
let sqlite: DatabaseSync;
let received: { issue: IssueThreadLink; notification: AgentNotify }[];
let receiver: NotificationReceiver;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	env = { DB: d1.db, AGENT_WEBHOOK_SECRET: SECRET } as unknown as Env;
	received = [];
	receiver = {
		receive: async (issue, notification) => {
			received.push({ issue, notification });
		},
	};
	sqlite
		.prepare(
			"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES (?, 'omni-stove/agent', 3, 0, 0)",
		)
		.run(THREAD);
	sqlite
		.prepare(
			"INSERT INTO issue_links (repo, issue_number, thread_id, parent_issue_number, kind, created_at) VALUES ('omni-stove/agent', 4, ?, 3, 'child', 0)",
		)
		.run(THREAD);
});

const started: AgentNotify = {
	repo: "omni-stove/agent",
	issue: 4,
	event: "run_started",
	workflow: "issue-worker",
	run_id: "123",
	run_url: "https://github.com/omni-stove/agent/actions/runs/123",
};

const finished: AgentNotify = {
	...started,
	pr: 7,
	event: "run_finished",
	conclusion: "success",
};

const child: IssueThreadLink = {
	repo: "omni-stove/agent",
	issueNumber: 4,
	threadId: THREAD,
	parentIssueNumber: 3,
	kind: "child",
};

function sign(body: string, secret = SECRET) {
	return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function post(body: string, signature?: string) {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
	};
	if (signature !== undefined) {
		headers["X-Agent-Signature"] = signature;
	}
	return notifyWebhook(() => receiver).request(
		"https://agent.example.com/webhooks/notify",
		{ method: "POST", headers, body },
		env,
	);
}

function send(notification: unknown) {
	const body = JSON.stringify(notification);
	return post(body, sign(body));
}

function runs() {
	return sqlite
		.prepare(
			"SELECT issue_number, workflow, run_id, status FROM runs ORDER BY id",
		)
		.all();
}

describe("POST /webhooks/notify", () => {
	it("run_started で running、run_finished で finished にし、どちらもスレッドに渡す", async () => {
		const start = await send(started);
		expect(start.status).toBe(200);
		expect(await start.json()).toEqual({ status: "delivered" });
		expect(runs()).toEqual([
			{
				issue_number: 4,
				workflow: "issue-worker",
				run_id: "123",
				status: "running",
			},
		]);

		const finish = await send(finished);
		expect(finish.status).toBe(200);
		expect(runs()).toEqual([
			{
				issue_number: 4,
				workflow: "issue-worker",
				run_id: "123",
				status: "finished",
			},
		]);
		expect(received).toEqual([
			{ issue: child, notification: started },
			{ issue: child, notification: finished },
		]);
	});

	it("ラベルを付けて待っていた行を running にする", async () => {
		sqlite.exec(
			"INSERT INTO runs (repo, issue_number, workflow, status, labeled_at) VALUES ('omni-stove/agent', 3, 'planner', 'expected', 1)",
		);
		const res = await send({ ...started, issue: 3, workflow: "planner" });
		expect(res.status).toBe(200);
		expect(runs()).toEqual([
			{
				issue_number: 3,
				workflow: "planner",
				run_id: "123",
				status: "running",
			},
		]);
		expect(received[0].issue).toEqual({
			...child,
			issueNumber: 3,
			kind: "parent",
		});
	});

	it("同じ通知が2度届いても run は1行のまま", async () => {
		await send(started);
		await send(started);
		expect(runs()).toHaveLength(1);
		expect(received).toHaveLength(2);
	});

	it.each<[string, AgentNotify]>([
		[
			"ci-gate の終わり",
			{ ...finished, workflow: "ci-gate", conclusion: "merged" },
		],
		[
			"着手できるようになった Issue",
			{ ...started, workflow: "unblock", event: "issues_unblocked" },
		],
	])("%s は run に書かずにスレッドに渡す", async (_, notification) => {
		const res = await send(notification);
		expect(res.status).toBe(200);
		expect(runs()).toEqual([]);
		expect(received).toEqual([{ issue: child, notification }]);
	});

	it("repo の大文字小文字が違っても同じスレッドに渡す", async () => {
		const res = await send({ ...started, repo: "Omni-Stove/Agent" });
		expect(res.status).toBe(200);
		expect(received.map((delivery) => delivery.issue.threadId)).toEqual([
			THREAD,
		]);
	});

	it.each([
		["知らない Issue", { ...started, issue: 99 }],
		["知らない repo", { ...started, repo: "omni-stove/.github" }],
	])("%s なら 200 で無視し、run にも書かない", async (_, notification) => {
		const res = await send(notification);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(received).toEqual([]);
		expect(runs()).toEqual([]);
	});

	it.each([
		["署名が無い", undefined],
		["鍵が違う", (body: string) => sign(body, "other-secret")],
		["本文が違う", (body: string) => sign(`${body} `)],
		["sha256= が無い", (body: string) => sign(body).slice("sha256=".length)],
	])("%s と 401 を返し、書かずに渡さない", async (_, signature) => {
		const body = JSON.stringify(started);
		const res = await post(
			body,
			typeof signature === "function" ? signature(body) : signature,
		);
		expect(res.status).toBe(401);
		expect(received).toEqual([]);
		expect(runs()).toEqual([]);
	});

	it("planner の署名ヘッダーでは通さない", async () => {
		const body = JSON.stringify(started);
		const res = await notifyWebhook(() => receiver).request(
			"https://agent.example.com/webhooks/notify",
			{ method: "POST", headers: { "X-Planner-Signature": sign(body) }, body },
			env,
		);
		expect(res.status).toBe(401);
	});

	it("JSON でない本文は 400 を返す", async () => {
		const body = "{";
		const res = await post(body, sign(body));
		expect(res.status).toBe(400);
		expect(received).toEqual([]);
	});

	it.each([
		["必須の項目が無い", { ...started, run_url: undefined }],
		["知らない項目がある", { ...started, extra: true }],
		["知らない event", { ...started, event: "run_failed" }],
		["issue が整数でない", { ...started, issue: "4" }],
	])("%s本文は 400 を返し、書かずに渡さない", async (_, notification) => {
		const res = await send(notification);
		expect(res.status).toBe(400);
		const json = (await res.json()) as { errors?: string[] };
		expect(json.errors?.length).toBeGreaterThan(0);
		expect(received).toEqual([]);
		expect(runs()).toEqual([]);
	});

	it("run を追う通知で run_id が空なら 400 を返す", async () => {
		const res = await send({ ...started, run_id: "" });
		expect(res.status).toBe(400);
		expect(runs()).toEqual([]);
		expect(received).toEqual([]);
	});

	it("AGENT_WEBHOOK_SECRET が未設定なら、空の鍵の署名も通さず 500 を返す", async () => {
		env = { ...env, AGENT_WEBHOOK_SECRET: "" };
		const body = JSON.stringify(started);
		const res = await post(body, sign(body, ""));
		expect(res.status).toBe(500);
		expect(received).toEqual([]);
	});

	it("スレッドの Agent が受け取れなければ 500 を返し、送り直しても run は1行のまま", async () => {
		receiver = {
			receive: async () => {
				throw new Error("agent is down");
			},
		};
		const res = await send(started);
		expect(res.status).toBe(500);
		receiver = { receive: async () => {} };
		expect((await send(started)).status).toBe(200);
		expect(runs()).toHaveLength(1);
	});

	it("run を書けなければ 500 を返し、スレッドには渡さない", async () => {
		const body = JSON.stringify(started);
		const res = await notifyWebhook(
			() => receiver,
			() => ({
				expect: async () => {
					throw new Error("unused");
				},
				start: async () => {
					throw new Error("D1 is down");
				},
				finish: async () => {
					throw new Error("D1 is down");
				},
				find: async () => null,
				active: async () => [],
				activeCount: async () => 0,
				markStalled: async () => null,
			}),
		).request(
			"https://agent.example.com/webhooks/notify",
			{ method: "POST", headers: { "X-Agent-Signature": sign(body) }, body },
			env,
		);
		expect(res.status).toBe(500);
		expect(received).toEqual([]);
	});
});
