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
import { D1ResultDeliveryLog } from "./deliveries";
import { type ActionsKeySource, CachedJwks } from "./oidc";
import { actionsToken, localKeys, signingKey } from "./oidc.test-helper";
import type { IssueWorkerResult } from "./types";
import { type ResultsWebhookDeps, resultsWebhook } from "./webhook";

const THREAD = "slack:C1:1700000000.000100";
const ENDPOINT = "https://agent.example.com/webhooks/results";
const KEY = signingKey("github-key");

let env: Env;
let sqlite: DatabaseSync;
let received: { issue: IssueThreadLink; envelope: WorkflowResultEnvelope }[];
let receiver: ResultReceiver;
let closing: Record<number, IssueRef[]>;
let github: Pick<GitHubOperations, "listClosingIssues">;
let keys: ActionsKeySource;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	env = { DB: d1.db } as unknown as Env;
	keys = localKeys(KEY);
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

type TokenOptions = Omit<Parameters<typeof actionsToken>[1], "aud"> & {
	aud?: string;
};

/** A token of the run that sent `envelope` (its `repo` and `run_id`), meant for the result webhook. */
function tokenFor(envelope: unknown, options: TokenOptions = {}) {
	const sent = envelope as { repo?: string; run_id?: string };
	return actionsToken(KEY, {
		aud: ENDPOINT,
		repository: sent.repo,
		runId: sent.run_id,
		...options,
	});
}

function post(
	body: string,
	headers: Record<string, string>,
	deps: ResultsWebhookDeps = {},
) {
	return resultsWebhook(() => receiver, {
		githubFor: () => github,
		keys,
		...deps,
	}).request(ENDPOINT, { method: "POST", headers, body }, env);
}

function send(
	envelope: unknown,
	options: TokenOptions = {},
	deps: ResultsWebhookDeps = {},
) {
	return post(
		JSON.stringify(envelope),
		{ Authorization: `Bearer ${tokenFor(envelope, options)}` },
		deps,
	);
}

function runs() {
	return sqlite
		.prepare(
			"SELECT issue_number, workflow, run_id, status FROM runs ORDER BY id",
		)
		.all();
}

function deliveries() {
	return sqlite
		.prepare(
			"SELECT repo, run_id, run_attempt, kind FROM result_deliveries ORDER BY rowid",
		)
		.all();
}

describe("POST /webhooks/results", () => {
	it("issue-worker の result を Issue のスレッドに渡し、run を running で記録する", async () => {
		const res = await send(worker);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(received).toEqual([
			{ issue: link(4), envelope: { ...worker, run_attempt: 1 } },
		]);
		expect(runs()).toEqual([
			{
				issue_number: 4,
				workflow: "issue-worker",
				run_id: "123",
				status: "running",
			},
		]);
		expect(deliveries()).toEqual([
			{
				repo: "omni-stove/agent",
				run_id: "123",
				run_attempt: 1,
				kind: "issue-worker",
			},
		]);
	});

	it("result を返す前に落ちた issue-worker は、run ID で記録済みの Issue に渡す", async () => {
		sqlite.exec(
			"INSERT INTO runs (repo, issue_number, workflow, run_id, status, started_at) VALUES ('omni-stove/agent', 4, 'issue-worker', '123', 'running', 1)",
		);
		const failed = { ...worker, job_result: "failure", result: null };
		const res = await send(failed);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(received).toEqual([
			{ issue: link(4), envelope: { ...failed, run_attempt: 1 } },
		]);
	});

	it("result も記録済みの run も無い issue-worker は無視する", async () => {
		const res = await send({ ...worker, job_result: "failure", result: null });
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(runs()).toEqual([]);
		expect(deliveries()).toEqual([]);
	});

	it("CI Gate の result は PR が閉じる Issue のうち、スレッドのあるものごとに渡し、run は書かない", async () => {
		closing[7] = [ref(4), ref(99), ref(5), ref(4, "Omni-Stove/Agent")];
		const res = await send(ciGate);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(received).toEqual([
			{ issue: link(4), envelope: { ...ciGate, run_attempt: 1 } },
			{ issue: link(5), envelope: { ...ciGate, run_attempt: 1 } },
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

	describe("重複", () => {
		it("同じ run の result を2回送ると2回目は duplicate で、スレッドには1回しか渡さない", async () => {
			expect(await (await send(worker)).json()).toEqual({
				status: "delivered",
			});
			const res = await send(worker);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ status: "duplicate" });
			expect(received).toHaveLength(1);
			expect(runs()).toHaveLength(1);
			expect(deliveries()).toHaveLength(1);
		});

		it("repo の綴りだけが違う封筒も同じ result とみなす", async () => {
			await send(worker);
			const res = await send(worker, {
				repository: "Omni-Stove/Agent",
				claims: { repository_owner: "omni-stove" },
			});
			expect(await res.json()).toEqual({ status: "duplicate" });
			expect(received).toHaveLength(1);
		});

		it("再実行 (run_attempt が上がった) の result は届ける", async () => {
			await send(worker);
			const res = await send(worker, { runAttempt: "2" });
			expect(await res.json()).toEqual({ status: "delivered" });
			expect(received.map(({ envelope }) => envelope.run_attempt)).toEqual([
				1, 2,
			]);
			expect(deliveries()).toMatchObject([
				{ run_attempt: 1 },
				{ run_attempt: 2 },
			]);
		});

		it("同じ run でも kind が違えば別の result として届ける", async () => {
			closing[7] = [ref(4)];
			await send(worker);
			const res = await send({ ...ciGate, run_id: "123" });
			expect(await res.json()).toEqual({ status: "delivered" });
			expect(received).toHaveLength(2);
		});

		it("無視した result は記録せず、スレッドができた後に送り直せば届ける", async () => {
			const envelope = { ...worker, result: { ...workerResult, issue: 9 } };
			expect(await (await send(envelope)).json()).toEqual({
				status: "ignored",
			});
			sqlite.exec(
				`INSERT INTO issue_links (repo, issue_number, thread_id, parent_issue_number, kind, created_at) VALUES ('omni-stove/agent', 9, '${THREAD}', 3, 'child', 0)`,
			);
			expect(await (await send(envelope)).json()).toEqual({
				status: "delivered",
			});
		});

		it("届けた記録を書けなくても delivered を返す", async () => {
			const failing = async () => {
				throw new Error("D1 is down");
			};
			const res = await send(
				worker,
				{},
				{
					deliveriesFor: (bindings) => {
						const log = new D1ResultDeliveryLog(bindings.DB);
						return {
							delivered: (key) => log.delivered(key),
							record: failing,
						};
					},
				},
			);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ status: "delivered" });
			expect(received).toHaveLength(1);
		});

		it("届けた記録を読めなければ 500 を返し、スレッドには渡さない", async () => {
			const failing = async () => {
				throw new Error("D1 is down");
			};
			const res = await send(
				worker,
				{},
				{ deliveriesFor: () => ({ delivered: failing, record: failing }) },
			);
			expect(res.status).toBe(500);
			expect(received).toEqual([]);
		});
	});

	describe("OIDC トークン", () => {
		const now = Math.floor(Date.now() / 1000);

		it("GitHub の鍵の代わりの鍵と kid が同じでも、別の鍵で署名されていれば 401 を返す", async () => {
			keys = localKeys(signingKey("github-key"));
			const res = await send(worker);
			expect(res.status).toBe(401);
			expect(received).toEqual([]);
			expect(deliveries()).toEqual([]);
		});

		it.each<[string, TokenOptions]>([
			[
				"iss が GitHub Actions でない",
				{ claims: { iss: "https://example.com" } },
			],
			["aud が受け口の URL でない", { aud: "https://agent.example.com/" }],
			[
				"repository_owner が omni-stove でない",
				{ claims: { repository_owner: "someone" } },
			],
			[
				"期限が切れている",
				{ claims: { iat: now - 600, nbf: now - 600, exp: now - 1 } },
			],
		])("%s と 401 を返し、書かずに渡さない", async (_, options) => {
			const res = await send(worker, options);
			expect(res.status).toBe(401);
			expect(received).toEqual([]);
			expect(runs()).toEqual([]);
			expect(deliveries()).toEqual([]);
		});

		it.each<[string, Record<string, string>]>([
			["Authorization が無い", {}],
			["Bearer でない", { Authorization: "Basic dXNlcjpwYXNz" }],
			["JWT でない", { Authorization: "Bearer not-a-jwt" }],
		])("%s と 401 を返す", async (_, headers) => {
			const res = await post(JSON.stringify(worker), headers);
			expect(res.status).toBe(401);
			expect(received).toEqual([]);
		});

		it("AGENT_WEBHOOK_SECRET の X-Signature-256 だけでは通さない", async () => {
			env = { ...env, AGENT_WEBHOOK_SECRET: "agent-secret" };
			const res = await post(JSON.stringify(worker), {
				"X-Signature-256": `sha256=${"0".repeat(64)}`,
			});
			expect(res.status).toBe(401);
		});

		it("AGENT_WEBHOOK_SECRET が無くても受ける", async () => {
			const res = await send(worker);
			expect(res.status).toBe(200);
		});

		it.each<[string, TokenOptions]>([
			["run_id", { runId: "999" }],
			["repo", { repository: "omni-stove/other" }],
		])("封筒の %s がトークンと違えば 401 を返す", async (_, options) => {
			const res = await send(worker, options);
			expect(res.status).toBe(401);
			expect(received).toEqual([]);
			expect(runs()).toEqual([]);
			expect(deliveries()).toEqual([]);
		});

		it("封筒の repo の綴りだけが違えば通し、スレッドと記録にはトークンの値を使う", async () => {
			const res = await send(
				{ ...worker, repo: "Omni-Stove/Agent" },
				{ repository: "omni-stove/agent" },
			);
			expect(await res.json()).toEqual({ status: "delivered" });
			expect(received).toEqual([
				{ issue: link(4), envelope: { ...worker, run_attempt: 1 } },
			]);
			expect(deliveries()).toMatchObject([{ repo: "omni-stove/agent" }]);
		});

		it("GitHub の鍵を取れなければ 500 を返し、スレッドには渡さない", async () => {
			keys = new CachedJwks(async () => {
				throw new Error("token.actions.githubusercontent.com is down");
			});
			const res = await send(worker);
			expect(res.status).toBe(500);
			expect(received).toEqual([]);
		});
	});

	it("JSON でない本文は 400 を返す", async () => {
		const res = await post("{", {
			Authorization: `Bearer ${tokenFor(worker)}`,
		});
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

	it("スレッドが受け取れなければ 500 を返し、記録しないので送り直せば届き、run は1行のまま", async () => {
		receiver = {
			receiveResult: async () => {
				throw new Error("agent is down");
			},
		};
		expect((await send(worker)).status).toBe(500);
		expect(deliveries()).toEqual([]);
		receiver = { receiveResult: async () => {} };
		const res = await send(worker);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(runs()).toHaveLength(1);
	});

	it("run を書けなければ 500 を返し、スレッドには渡さない", async () => {
		const failing = async () => {
			throw new Error("D1 is down");
		};
		const res = await send(
			worker,
			{},
			{
				ledgerFor: () => ({
					expect: failing,
					start: failing,
					finish: failing,
					find: failing,
					active: failing,
					activeCount: failing,
					markStalled: failing,
				}),
			},
		);
		expect(res.status).toBe(500);
		expect(received).toEqual([]);
	});
});
