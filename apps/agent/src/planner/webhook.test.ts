import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { Env } from "../types";
import type { PlannerResult, PlannerWebhook } from "./types";
import { type PlannerResultReceiver, plannerWebhook } from "./webhook";

const SECRET = "webhook-secret";
const THREAD = "slack:C1:1700000000.000100";

let env: Env;
let sqlite: DatabaseSync;
let received: { threadId: string; webhook: PlannerWebhook }[];
let receiver: PlannerResultReceiver;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	env = { DB: d1.db, AGENT_WEBHOOK_SECRET: SECRET } as unknown as Env;
	received = [];
	receiver = {
		receive: async (threadId, webhook) => {
			received.push({ threadId, webhook });
		},
	};
	sqlite
		.prepare(
			"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES (?, 'omni-stove/agent', 3, 0, 0)",
		)
		.run(THREAD);
});

const plan: PlannerResult = {
	title: "planner 用の API を作る",
	goal: "planner とやり取りする口を作る",
	done_when: "make test が通る",
	issues: [
		{
			key: "api",
			label: "implementation",
			title: "API を作る",
			task: "一覧を返す",
			check: "curl で叩く",
			files: ["apps/agent/src/planner/api.ts"],
			blocked_by: [],
			existing_issue: null,
		},
	],
	questions: [
		{
			id: "path",
			question: "パスは？",
			options: [
				{ id: "api", label: "/api", description: "API の下に置く" },
				{ id: "root", label: "/", description: "直下に置く" },
			],
			recommended: "api",
		},
	],
	decisions: [],
	constraints: [],
	investigation: { read_files: [], changed_files: [], notes: "" },
};

const succeeded: PlannerWebhook = {
	repo: "omni-stove/agent",
	issue: 3,
	run_id: "123",
	run_url: "https://github.com/omni-stove/.github/actions/runs/123",
	status: "succeeded",
	result: plan,
	filed: null,
	truncated_references: [
		{ id: "doc", title: "仕様書", action: "truncated", bytes: 2_000_000 },
	],
	error: "",
};

const failed: PlannerWebhook = {
	...succeeded,
	status: "failed",
	result: null,
	truncated_references: [],
	error: "timeout",
};

function sign(body: string, secret = SECRET) {
	return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function post(body: string, signature?: string) {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
	};
	if (signature !== undefined) {
		headers["X-Planner-Signature"] = signature;
	}
	return plannerWebhook(() => receiver).request(
		"https://agent.example.com/webhooks/planner",
		{ method: "POST", headers, body },
		env,
	);
}

describe("POST /webhooks/planner", () => {
	it.each([
		["計画つき", succeeded],
		["失敗", failed],
	])("正しい署名の%sの結果をスレッドの Agent に渡す", async (_, webhook) => {
		const body = JSON.stringify(webhook);
		const res = await post(body, sign(body));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(received).toEqual([{ threadId: THREAD, webhook }]);
	});

	it("起票した子と manual を issue_links にスレッドと親ごと書いてから渡す", async () => {
		const withManual: PlannerResult = {
			...plan,
			issues: [
				plan.issues[0],
				{ ...plan.issues[0], key: "check", label: "manual", files: [] },
			],
		};
		const webhook: PlannerWebhook = {
			...succeeded,
			result: withManual,
			filed: {
				parent: { number: 3, url: "https://github.com/omni-stove/agent/3" },
				issues: [
					{
						key: "api",
						number: 4,
						url: "https://github.com/omni-stove/agent/4",
					},
					{
						key: "check",
						number: 5,
						url: "https://github.com/omni-stove/agent/5",
					},
				],
			},
		};
		const body = JSON.stringify(webhook);
		const res = await post(body, sign(body));
		expect(res.status).toBe(200);
		const links = sqlite
			.prepare(
				"SELECT issue_number, thread_id, parent_issue_number, kind FROM issue_links ORDER BY issue_number",
			)
			.all();
		expect(links).toEqual([
			{
				issue_number: 4,
				thread_id: THREAD,
				parent_issue_number: 3,
				kind: "child",
			},
			{
				issue_number: 5,
				thread_id: THREAD,
				parent_issue_number: 3,
				kind: "manual",
			},
		]);
		expect(received).toHaveLength(1);
	});

	it("署名の16進は大文字でもよい", async () => {
		const body = JSON.stringify(succeeded);
		const hex = sign(body).slice("sha256=".length).toUpperCase();
		const res = await post(body, `sha256=${hex}`);
		expect(res.status).toBe(200);
		expect(received).toHaveLength(1);
	});

	it("repo の大文字小文字が違っても同じスレッドに渡す", async () => {
		const body = JSON.stringify({ ...succeeded, repo: "Omni-Stove/Agent" });
		const res = await post(body, sign(body));
		expect(res.status).toBe(200);
		expect(received.map((delivery) => delivery.threadId)).toEqual([THREAD]);
	});

	it.each([
		["知らない Issue", { ...succeeded, issue: 99 }],
		["知らない repo", { ...succeeded, repo: "omni-stove/.github" }],
	])("%s なら 200 で無視する", async (_, webhook) => {
		const body = JSON.stringify(webhook);
		const res = await post(body, sign(body));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(received).toEqual([]);
	});

	it.each([
		["署名が無い", undefined],
		["鍵が違う", (body: string) => sign(body, "other-secret")],
		["本文が違う", (body: string) => sign(`${body} `)],
		["sha256= が無い", (body: string) => sign(body).slice("sha256=".length)],
		["16進でない", () => `sha256=${"z".repeat(64)}`],
		["長さが違う", (body: string) => sign(body).slice(0, -2)],
	])("%s と 401 を返し、渡さない", async (_, signature) => {
		const body = JSON.stringify(succeeded);
		const res = await post(
			body,
			typeof signature === "function" ? signature(body) : signature,
		);
		expect(res.status).toBe(401);
		expect(received).toEqual([]);
	});

	it("署名は本文より先に見るので、署名の無い壊れた本文も 401 にする", async () => {
		const res = await post("{");
		expect(res.status).toBe(401);
	});

	it("JSON でない本文は 400 を返す", async () => {
		const body = "{";
		const res = await post(body, sign(body));
		expect(res.status).toBe(400);
		expect(received).toEqual([]);
	});

	it.each([
		["必須の項目が無い", { ...succeeded, run_id: undefined }],
		["知らない項目がある", { ...succeeded, extra: true }],
		["status が enum にない", { ...succeeded, status: "cancelled" }],
		["issue が整数でない", { ...succeeded, issue: 3.5 }],
		[
			"計画の中が schema に合わない",
			{ ...succeeded, result: { ...plan, issues: [] } },
		],
		[
			"質問 ID の形が違う",
			{
				...succeeded,
				result: { ...plan, questions: [{ ...plan.questions[0], id: "Path" }] },
			},
		],
		["オブジェクトでない", [succeeded]],
	])("%s本文は 400 を返し、渡さない", async (_, webhook) => {
		const body = JSON.stringify(webhook);
		const res = await post(body, sign(body));
		expect(res.status).toBe(400);
		const json = (await res.json()) as { errors?: string[] };
		expect(json.errors?.length).toBeGreaterThan(0);
		expect(received).toEqual([]);
	});

	it("AGENT_WEBHOOK_SECRET が未設定なら、空の鍵の署名も通さず 500 を返す", async () => {
		env = { ...env, AGENT_WEBHOOK_SECRET: "" };
		const body = JSON.stringify(succeeded);
		const res = await post(body, sign(body, ""));
		expect(res.status).toBe(500);
		expect(received).toEqual([]);
	});

	it("スレッドの Agent が受け取れなければ 500 を返す", async () => {
		receiver = {
			receive: async () => {
				throw new Error("agent is down");
			},
		};
		const body = JSON.stringify(succeeded);
		const res = await post(body, sign(body));
		expect(res.status).toBe(500);
	});
});
