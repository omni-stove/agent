import { createHmac } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { zipOf } from "../github/zip.test-helper";
import {
	actionsToken,
	localKeys,
	signingKey,
} from "../results/oidc.test-helper";
import { resultsWebhook } from "../results/webhook";
import type {
	Env,
	GitHubEventReceiver,
	IssueRef,
	IssueThreadLink,
	PullRequestRef,
	RunArtifact,
	StalledPullRequestNotice,
	ThreadGitHubEvent,
	WorkflowResultEnvelope,
} from "../types";
import { type AppGitHub, githubWebhook } from "./webhook";

const SECRET = "github-secret";
const AGENT_SECRET = "agent-secret";
const RESULT_KEY = signingKey("github-key");
const THREAD = "slack:C1:1700000000.000100";
const BOT = "omni-stove-agent[bot]";
const REPO = { full_name: "omni-stove/agent" };

let env: Env;
let sqlite: DatabaseSync;
let events: { issue: IssueThreadLink; event: ThreadGitHubEvent }[];
let notices: StalledPullRequestNotice[];
/** The repos `watchConflicts` was called for. */
let watched: string[];
let results: { issue: IssueThreadLink; envelope: WorkflowResultEnvelope }[];
let receiver: GitHubEventReceiver;
let closing: Record<number, IssueRef[]>;
/** The open PRs whose head is each commit, keyed by its SHA. */
let commitPulls: Record<string, PullRequestRef[]>;
let github: AppGitHub;
/** The artifacts of run 123, and the archive each downloads as, keyed by artifact ID. */
let artifacts: RunArtifact[];
let archives: Record<number, Uint8Array>;
let deliveries: number;

/** Starts from a new database holding the thread of parent #3 and its child #4, and nothing received. */
function reset() {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	env = {
		DB: d1.db,
		GITHUB_WEBHOOK_SECRET: SECRET,
		AGENT_WEBHOOK_SECRET: AGENT_SECRET,
	} as unknown as Env;
	events = [];
	notices = [];
	watched = [];
	results = [];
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
}

beforeEach(() => {
	reset();
	deliveries = 0;
	receiver = {
		receiveGitHubEvent: async (issue, event) => {
			events.push({ issue, event });
		},
		notifyStalledPullRequest: async (notice) => {
			notices.push(notice);
		},
		watchConflicts: async (repo) => {
			watched.push(repo);
		},
	};
	closing = {};
	commitPulls = {};
	artifacts = [];
	archives = {};
	github = {
		listClosingIssues: async ({ pull }) => closing[pull] ?? [],
		pullRequestsOfCommit: async (_repo, sha) => commitPulls[sha] ?? [],
		appBotLogin: async () => BOT,
		listRunArtifacts: async ({ runId, name }) =>
			runId === "123"
				? artifacts.filter((artifact) => artifact.name === name)
				: [],
		downloadArtifact: async ({ artifactId }) => {
			const archive = archives[artifactId];
			if (archive === undefined) {
				throw new Error(`no artifact ${artifactId}`);
			}
			return archive;
		},
	};
});

const child: IssueThreadLink = {
	repo: "omni-stove/agent",
	issueNumber: 4,
	threadId: THREAD,
	parentIssueNumber: 3,
	kind: "child",
};

function sign(body: string, secret: string) {
	return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function post(
	event: string,
	payload: unknown,
	options: { signature?: string | null; delivery?: string } = {},
) {
	const body = JSON.stringify(payload);
	deliveries += 1;
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		"X-GitHub-Event": event,
		"X-GitHub-Delivery": options.delivery ?? `delivery-${deliveries}`,
	};
	const signature =
		options.signature === undefined ? sign(body, SECRET) : options.signature;
	if (signature !== null) {
		headers["X-Hub-Signature-256"] = signature;
	}
	return githubWebhook(() => receiver, { githubFor: () => github }).request(
		"https://agent.example.com/webhooks/github",
		{ method: "POST", headers, body },
		env,
	);
}

function postResult(envelope: WorkflowResultEnvelope) {
	const url = "https://agent.example.com/webhooks/results";
	const token = actionsToken(RESULT_KEY, {
		aud: url,
		repository: envelope.repo,
		runId: envelope.run_id,
	});
	return resultsWebhook(
		() => ({
			receiveResult: async (issue, sent) => {
				results.push({ issue, envelope: sent });
			},
		}),
		{ githubFor: () => github, keys: localKeys(RESULT_KEY) },
	).request(
		url,
		{
			method: "POST",
			headers: { Authorization: `Bearer ${token}` },
			body: JSON.stringify(envelope),
		},
		env,
	);
}

/** An `issue_comment` payload on #`number`, by a bot unless `userType` says otherwise. */
function comment(input: {
	number: number;
	body: string;
	onPullRequest?: boolean;
	action?: "created" | "edited";
	userType?: "Bot" | "User";
}) {
	return {
		action: input.action ?? "created",
		issue: {
			number: input.number,
			...(input.onPullRequest === true ? { pull_request: { url: "u" } } : {}),
		},
		comment: {
			id: 1000 + input.number,
			html_url: `https://github.com/omni-stove/agent/issues/${input.number}#issuecomment-1`,
			body: input.body,
			user: { login: "github-actions[bot]", type: input.userType ?? "Bot" },
		},
		repository: REPO,
	};
}

/** A `deployment_status` payload of a successful preview deployment of commit `sha`. */
function deploymentStatus(sha: string) {
	return {
		action: "created",
		deployment_status: {
			state: "success",
			environment: "Preview",
			environment_url: "https://pr-7.preview.example.com",
		},
		deployment: { sha, environment: "Preview" },
		repository: REPO,
	};
}

function labeled(label = "implementation", sender = BOT, issue = 4) {
	return {
		action: "labeled",
		issue: { number: issue, state_reason: null },
		label: { name: label },
		sender: { login: sender, type: "Bot" },
		repository: REPO,
	};
}

function workflowRun(
	action: "requested" | "in_progress" | "completed",
	options: {
		title?: string;
		attempt?: number;
		conclusion?: string | null;
		startedAt?: string;
	} = {},
) {
	return {
		action,
		workflow_run: {
			id: 123,
			name: "issue-worker",
			display_title: options.title ?? "issue-worker #4 implementation",
			run_attempt: options.attempt ?? 1,
			run_started_at: options.startedAt ?? "2026-12-01T00:00:00Z",
			event: "issues",
			head_repository: { full_name: REPO.full_name },
			status: action === "completed" ? "completed" : "queued",
			conclusion:
				options.conclusion !== undefined
					? options.conclusion
					: action === "completed"
						? "success"
						: null,
			html_url: "https://github.com/omni-stove/agent/actions/runs/123",
		},
		repository: REPO,
		sender: { login: BOT, type: "Bot" },
	};
}

const workerResult: WorkflowResultEnvelope = {
	kind: "issue-worker",
	repo: "omni-stove/agent",
	run_id: "123",
	run_url: "https://github.com/omni-stove/agent/actions/runs/123",
	job_result: "success",
	result: {
		mode: "implementation",
		issue: 4,
		label: "implementation",
		pr: 7,
	},
};

function runs() {
	return sqlite
		.prepare(
			"SELECT issue_number, workflow, run_id, status, run_attempt, display_title, conclusion, labeled_at IS NOT NULL AS labeled FROM runs ORDER BY id",
		)
		.all();
}

function statuses() {
	return runs().map((row) => row.status);
}

describe("POST /webhooks/github", () => {
	it("App が付けたラベル、requested、completed で runs が expected、running、finished と進み、completed だけがスレッドに渡る", async () => {
		const label = await post("issues", labeled(), { delivery: "d-label" });
		expect(label.status).toBe(200);
		expect(await label.json()).toEqual({ status: "recorded" });
		expect(statuses()).toEqual(["expected"]);

		const requested = await post("workflow_run", workflowRun("requested"));
		expect(await requested.json()).toEqual({ status: "recorded" });
		expect(statuses()).toEqual(["running"]);

		const progressing = await post("workflow_run", workflowRun("in_progress"));
		expect(await progressing.json()).toEqual({ status: "recorded" });

		const completed = await post("workflow_run", workflowRun("completed"), {
			delivery: "d-completed",
		});
		expect(completed.status).toBe(200);
		expect(await completed.json()).toEqual({ status: "delivered" });
		expect(runs()).toEqual([
			{
				issue_number: 4,
				workflow: "issue-worker",
				run_id: "123",
				status: "finished",
				run_attempt: 1,
				display_title: "issue-worker #4 implementation",
				conclusion: "success",
				labeled: 1,
			},
		]);
		expect(events).toEqual([
			{
				issue: child,
				event: {
					kind: "run_finished",
					deliveryId: "d-completed",
					repo: "omni-stove/agent",
					issueNumber: 4,
					workflow: "issue-worker",
					runId: "123",
					runAttempt: 1,
					runUrl: "https://github.com/omni-stove/agent/actions/runs/123",
					conclusion: "success",
				},
			},
		]);
	});

	it("planning ラベルと planner の run は親 Issue の行で追う", async () => {
		await post("issues", labeled("planning", BOT, 3));
		await post(
			"workflow_run",
			workflowRun("requested", { title: "planner #3 planning" }),
		);
		expect(runs()).toMatchObject([
			{ issue_number: 3, workflow: "planner", status: "running" },
		]);
	});

	it("App 以外が付けたラベルは run を待たず、スレッドにも渡さない", async () => {
		const res = await post("issues", labeled("implementation", "octocat"));
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(runs()).toEqual([]);
		expect(events).toEqual([]);
	});

	it("workflow を起動しないラベルは無視する", async () => {
		const res = await post("issues", labeled("documentation"));
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(runs()).toEqual([]);
	});

	it("App の login を読めなければ 500 を返し、run を待たない", async () => {
		github = {
			...github,
			appBotLogin: async () => {
				throw new Error("GitHub is down");
			},
		};
		const res = await post("issues", labeled());
		expect(res.status).toBe(500);
		expect(runs()).toEqual([]);
	});

	it.each([
		["run-name の無い run", "Merge pull request #9"],
		["追わない workflow", "ci-gate #4"],
		["Issue 番号の形が違う", "issue-worker #04 implementation"],
		["ラベルの無い", "issue-worker #4"],
		["起動しないラベルの", "issue-worker #4 documentation"],
		["別の workflow のラベルの", "issue-worker #4 planning"],
	])("%sの workflow_run は無視する", async (_, title) => {
		const res = await post("workflow_run", workflowRun("requested", { title }));
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(runs()).toEqual([]);
	});

	it("run-name の後ろに続く題は読み飛ばす", async () => {
		const res = await post(
			"workflow_run",
			workflowRun("requested", {
				title: "issue-worker #4 implementation 画面を直す",
			}),
		);
		expect(await res.json()).toEqual({ status: "recorded" });
		expect(statuses()).toEqual(["running"]);
	});

	it.each([
		["issues.labeled", "issues", labeled("implementation", BOT, 99)],
		[
			"workflow_run",
			"workflow_run",
			workflowRun("requested", { title: "issue-worker #99 implementation" }),
		],
		[
			"issues.closed",
			"issues",
			{ action: "closed", issue: { number: 99 }, repository: REPO },
		],
	])(
		"知らない Issue の %s は 200 ignored を返し、何も書かない",
		async (_, name, payload) => {
			const res = await post(name, payload);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ status: "ignored" });
			expect(runs()).toEqual([]);
			expect(events).toEqual([]);
		},
	);

	it("知らない repo の run は無視する", async () => {
		const res = await post("workflow_run", {
			...workflowRun("requested"),
			repository: { full_name: "omni-stove/.github" },
		});
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(runs()).toEqual([]);
	});

	it("Issue が閉じたらスレッドに渡す", async () => {
		const res = await post(
			"issues",
			{
				action: "closed",
				issue: { number: 4, state_reason: "completed" },
				repository: REPO,
			},
			{ delivery: "d-closed" },
		);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(events).toEqual([
			{
				issue: child,
				event: {
					kind: "issue_closed",
					deliveryId: "d-closed",
					repo: "omni-stove/agent",
					issueNumber: 4,
					closeReason: "completed",
				},
			},
		]);
	});

	it("merge された PR は GitHub で引いた Issue のうち、スレッドのあるものごとに渡す", async () => {
		closing[7] = [
			{
				repo: "omni-stove/agent",
				number: 4,
				url: "https://github.com/omni-stove/agent/issues/4",
			},
			{
				repo: "omni-stove/agent",
				number: 99,
				url: "https://github.com/omni-stove/agent/issues/99",
			},
			{
				repo: "omni-stove/agent",
				number: 3,
				url: "https://github.com/omni-stove/agent/issues/3",
			},
		];
		const res = await post(
			"pull_request",
			{
				action: "closed",
				pull_request: {
					number: 7,
					merged: true,
					html_url: "https://github.com/omni-stove/agent/pull/7",
				},
				repository: REPO,
			},
			{ delivery: "d-merged" },
		);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(watched).toEqual(["omni-stove/agent"]);
		expect(
			events.map(({ issue, event }) => [issue.issueNumber, event]),
		).toEqual([
			[
				4,
				{
					kind: "pull_request_merged",
					deliveryId: "d-merged",
					repo: "omni-stove/agent",
					issueNumber: 4,
					prNumber: 7,
					prUrl: "https://github.com/omni-stove/agent/pull/7",
				},
			],
			[
				3,
				{
					kind: "pull_request_merged",
					deliveryId: "d-merged",
					repo: "omni-stove/agent",
					issueNumber: 3,
					prNumber: 7,
					prUrl: "https://github.com/omni-stove/agent/pull/7",
				},
			],
		]);
	});

	it("merge されずに閉じた PR と、スレッドのある Issue を閉じない PR は無視する", async () => {
		const pull = (merged: boolean) => ({
			action: "closed",
			pull_request: { number: 8, merged, html_url: "u" },
			repository: REPO,
		});
		expect(await (await post("pull_request", pull(false))).json()).toEqual({
			status: "ignored",
		});
		expect(await (await post("pull_request", pull(true))).json()).toEqual({
			status: "ignored",
		});
		expect(events).toEqual([]);
		expect(watched).toEqual(["omni-stove/agent"]);
	});

	it("merge された PR のコンフリクトの確認を予定できなくても、Issue のスレッドへは渡す", async () => {
		closing[7] = [
			{
				repo: "omni-stove/agent",
				number: 4,
				url: "https://github.com/omni-stove/agent/issues/4",
			},
		];
		receiver = {
			...receiver,
			watchConflicts: async () => {
				throw new Error("DO unavailable");
			},
		};
		const res = await post("pull_request", {
			action: "closed",
			pull_request: { number: 7, merged: true, html_url: "u" },
			repository: REPO,
		});
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(events.map(({ event }) => event.kind)).toEqual([
			"pull_request_merged",
		]);
	});

	it("preview の deployment_status は、その commit を head に持つ PR が閉じる Issue ごとに preview_ready として渡す", async () => {
		const sha = "a".repeat(40);
		commitPulls[sha] = [
			{
				repo: "omni-stove/agent",
				number: 7,
				url: "https://github.com/omni-stove/agent/pull/7",
			},
		];
		closing[7] = [
			{
				repo: "omni-stove/agent",
				number: 4,
				url: "https://github.com/omni-stove/agent/issues/4",
			},
			{
				repo: "omni-stove/agent",
				number: 99,
				url: "https://github.com/omni-stove/agent/issues/99",
			},
		];
		const res = await post("deployment_status", deploymentStatus(sha), {
			delivery: "d-preview",
		});
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(events).toEqual([
			{
				issue: child,
				event: {
					kind: "preview_ready",
					deliveryId: "d-preview",
					repo: "omni-stove/agent",
					issueNumber: 4,
					prNumber: 7,
					prUrl: "https://github.com/omni-stove/agent/pull/7",
					sha,
					environmentUrl: "https://pr-7.preview.example.com/",
				},
			},
		]);
	});

	it("本番や失敗の deployment_status、スレッドのある Issue を閉じる PR が無い commit は無視する", async () => {
		const sha = "b".repeat(40);
		const production = deploymentStatus(sha);
		production.deployment.environment = "Production";
		const failed = deploymentStatus(sha);
		failed.deployment_status.state = "failure";
		for (const payload of [production, failed, deploymentStatus(sha)]) {
			expect(await (await post("deployment_status", payload)).json()).toEqual({
				status: "ignored",
			});
		}
		expect(events).toEqual([]);
	});

	it("deployment の PR を GitHub で引けなければ 500 を返す", async () => {
		github.pullRequestsOfCommit = async () => {
			throw new Error("GitHub is down");
		};
		const res = await post(
			"deployment_status",
			deploymentStatus("c".repeat(40)),
		);
		expect(res.status).toBe(500);
		expect(events).toEqual([]);
	});

	it("worker が何も変更しなかったという bot のコメントは、Issue のスレッドに worker_no_change として渡す", async () => {
		const res = await post(
			"issue_comment",
			comment({
				number: 4,
				body: "エージェントはコードを変更せずに終了したため、PR は作成していない。\n\n> 既に実装済みだった\n\n実行ログ: https://github.com/omni-stove/agent/actions/runs/55",
			}),
			{ delivery: "d-no-change" },
		);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(events).toEqual([
			{
				issue: child,
				event: {
					kind: "worker_no_change",
					deliveryId: "d-no-change",
					repo: "omni-stove/agent",
					issueNumber: 4,
					runId: "55",
					runUrl: "https://github.com/omni-stove/agent/actions/runs/55",
					message: "既に実装済みだった",
				},
			},
		]);
	});

	it("CI Gate が PR を止めたという bot のコメントは、PR が閉じる Issue ごとに pull_request_stalled として渡す", async () => {
		closing[7] = [
			{
				repo: "omni-stove/agent",
				number: 4,
				url: "https://github.com/omni-stove/agent/issues/4",
			},
		];
		const res = await post(
			"issue_comment",
			comment({
				number: 7,
				onPullRequest: true,
				action: "edited",
				body: "<!-- agent-fix-conflict -->\nCI の実行中に `agent/4` が base とコンフリクトするようになり、自動では解消しきれなかったため push を見送った。手で直してほしい。\n\n実行ログ: https://github.com/omni-stove/agent/actions/runs/66",
			}),
			{ delivery: "d-stalled" },
		);
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(events).toEqual([
			{
				issue: child,
				event: {
					kind: "pull_request_stalled",
					deliveryId: "d-stalled",
					repo: "omni-stove/agent",
					issueNumber: 4,
					prNumber: 7,
					stall: "conflict",
					runId: "66",
					runUrl: "https://github.com/omni-stove/agent/actions/runs/66",
				},
			},
		]);
	});

	it("スレッドのある Issue を閉じない PR を CI Gate が止めたら、チャンネルへの通知に渡し、同じ run の編集や再送では渡さない", async () => {
		const stalled = (run: number) =>
			comment({
				number: 9,
				onPullRequest: true,
				action: "edited",
				body: `<!-- agent-fix-giveup -->\n自動修正を打ち切った。\n\n実行ログ: https://github.com/omni-stove/agent/actions/runs/${run}`,
			});
		expect(await (await post("issue_comment", stalled(70))).json()).toEqual({
			status: "delivered",
		});
		expect(await (await post("issue_comment", stalled(70))).json()).toEqual({
			status: "ignored",
		});
		expect(await (await post("issue_comment", stalled(71))).json()).toEqual({
			status: "delivered",
		});
		expect(events).toEqual([]);
		expect(notices).toEqual([
			{
				repo: "omni-stove/agent",
				prNumber: 9,
				stall: "fix_gave_up",
				runId: "70",
				runUrl: "https://github.com/omni-stove/agent/actions/runs/70",
			},
			{
				repo: "omni-stove/agent",
				prNumber: 9,
				stall: "fix_gave_up",
				runId: "71",
				runUrl: "https://github.com/omni-stove/agent/actions/runs/71",
			},
		]);
	});

	it("チャンネルへの通知に失敗したら 500 を返し、送り直せば通知する", async () => {
		const stalled = comment({
			number: 9,
			onPullRequest: true,
			body: "<!-- agent-fix-conflict -->\n解消できなかった。\n\n実行ログ: https://github.com/omni-stove/agent/actions/runs/80",
		});
		const notify = receiver.notifyStalledPullRequest;
		receiver = {
			...receiver,
			notifyStalledPullRequest: async () => {
				throw new Error("slack is down");
			},
		};
		expect((await post("issue_comment", stalled)).status).toBe(500);
		receiver = { ...receiver, notifyStalledPullRequest: notify };
		expect(await (await post("issue_comment", stalled)).json()).toEqual({
			status: "delivered",
		});
		expect(notices.map((notice) => notice.runId)).toEqual(["80"]);
	});

	it("人のコメント、他の文面のコメント、スレッドの無い Issue へのコメントは無視する", async () => {
		const noChange =
			"エージェントはコードを変更せずに終了したため、PR は作成していない。";
		for (const payload of [
			comment({ number: 4, body: noChange, userType: "User" }),
			comment({ number: 4, body: "PR を作りました" }),
			comment({ number: 99, body: noChange }),
			comment({ number: 4, body: "<!-- agent-fix-giveup -->\n止めた" }),
		]) {
			expect(await (await post("issue_comment", payload)).json()).toEqual({
				status: "ignored",
			});
		}
		expect(events).toEqual([]);
	});

	it("PR が閉じる Issue を引けなければ 500 を返す", async () => {
		github = {
			...github,
			listClosingIssues: async () => {
				throw new Error("GitHub is down");
			},
		};
		const res = await post("pull_request", {
			action: "closed",
			pull_request: { number: 7, merged: true, html_url: "u" },
			repository: REPO,
		});
		expect(res.status).toBe(500);
	});

	it.each([
		["ping", { zen: "Keep it logically awesome." }],
		["issues", { ...labeled(), action: "opened" }],
		["workflow_run", { ...workflowRun("requested"), action: "queued" }],
		["push", { ref: "refs/heads/main" }],
	])("関係のないイベント %s は 200 ignored を返す", async (name, payload) => {
		const res = await post(name, payload);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(runs()).toEqual([]);
		expect(events).toEqual([]);
	});

	it.each([
		["署名が無い", null],
		["鍵が違う", (body: string) => sign(body, "other-secret")],
		["AGENT_WEBHOOK_SECRET の署名", (body: string) => sign(body, AGENT_SECRET)],
	])("%s と 401 を返し、書かずに渡さない", async (_, signature) => {
		const payload = labeled();
		const body = JSON.stringify(payload);
		const res = await post("issues", payload, {
			signature: typeof signature === "function" ? signature(body) : signature,
		});
		expect(res.status).toBe(401);
		expect(runs()).toEqual([]);
		expect(events).toEqual([]);
	});

	it("GITHUB_WEBHOOK_SECRET が未設定なら、空の鍵の署名も通さず 500 を返す", async () => {
		env = { ...env, GITHUB_WEBHOOK_SECRET: "" };
		const payload = labeled();
		const res = await post("issues", payload, {
			signature: sign(JSON.stringify(payload), ""),
		});
		expect(res.status).toBe(500);
		expect(events).toEqual([]);
	});

	it.each([
		["run ID の無い", { ...workflowRun("requested"), workflow_run: {} }],
		["結論の無い completed の", workflowRun("completed", { conclusion: null })],
		["Issue 番号の無い", { ...labeled(), issue: {} }],
	])("%s イベントは 400 を返す", async (_, payload) => {
		const name = "workflow_run" in payload ? "workflow_run" : "issues";
		const res = await post(name, payload);
		expect(res.status).toBe(400);
		expect(runs()).toEqual([]);
	});

	it("スレッドが受け取れなければ 500 を返し、送り直しても run は1行のまま", async () => {
		await post("issues", labeled());
		receiver = {
			...receiver,
			receiveGitHubEvent: async () => {
				throw new Error("agent is down");
			},
		};
		const completed = workflowRun("completed");
		expect((await post("workflow_run", completed)).status).toBe(500);
		receiver = { ...receiver, receiveGitHubEvent: async () => {} };
		expect((await post("workflow_run", completed)).status).toBe(200);
		expect(statuses()).toEqual(["finished"]);
	});

	it("再実行は終わった run を running に戻し、その completed をまた渡す", async () => {
		await post("workflow_run", workflowRun("requested"));
		await post(
			"workflow_run",
			workflowRun("completed", { conclusion: "failure" }),
		);
		await post("workflow_run", workflowRun("requested", { attempt: 2 }));
		expect(runs()).toMatchObject([{ status: "running", run_attempt: 2 }]);
		await post("workflow_run", workflowRun("completed", { attempt: 2 }));
		expect(runs()).toMatchObject([
			{ status: "finished", run_attempt: 2, conclusion: "success" },
		]);
		expect(
			events.map(({ event }) =>
				event.kind === "run_finished"
					? [event.runAttempt, event.conclusion]
					: null,
			),
		).toEqual([
			[1, "failure"],
			[2, "success"],
		]);
	});
});

describe("issue-worker の result と workflow_run.completed の順番", () => {
	async function labeledAndRequested() {
		await post("issues", labeled());
		await post("workflow_run", workflowRun("requested"));
	}

	function finalState() {
		return {
			runs: runs(),
			results: results.map(({ issue, envelope }) => [issue, envelope]),
			events: events.map(({ issue, event }) => [issue, event.kind]),
		};
	}

	it("result が completed の前でも後でも、最後の状態は同じになる", async () => {
		await labeledAndRequested();
		expect((await postResult(workerResult)).status).toBe(200);
		expect(statuses()).toEqual(["running"]);
		await post("workflow_run", workflowRun("completed"));
		const resultFirst = finalState();

		reset();
		await labeledAndRequested();
		await post("workflow_run", workflowRun("completed"));
		expect((await postResult(workerResult)).status).toBe(200);
		const completedFirst = finalState();

		expect(completedFirst.runs).toEqual([
			{
				issue_number: 4,
				workflow: "issue-worker",
				run_id: "123",
				status: "finished",
				run_attempt: 1,
				display_title: "issue-worker #4 implementation",
				conclusion: "success",
				labeled: 1,
			},
		]);
		expect(completedFirst.results).toEqual([
			[child, { ...workerResult, run_attempt: 1 }],
		]);
		expect(completedFirst).toEqual(resultFirst);
	});

	it("requested を取りこぼしても、result で running にして completed で閉じる", async () => {
		await post("issues", labeled());
		await postResult(workerResult);
		expect(runs()).toMatchObject([
			{ run_id: "123", status: "running", labeled: 1 },
		]);
		await post("workflow_run", workflowRun("completed"));
		expect(runs()).toMatchObject([
			{ run_id: "123", status: "finished", run_attempt: 1 },
		]);
	});
});

describe("issue-worker の usage の記録", () => {
	const usage = {
		provider: "claude",
		model: "claude-opus-5-5",
		input_tokens: 1000,
		output_tokens: 200,
		cache_read_input_tokens: 3000,
		cache_creation_input_tokens: 400,
		cost_usd: 0.5,
		duration_ms: 60000,
	};

	/** Gives run 123 an `agent-usage` artifact `id` uploaded at `createdAt`, holding `content` as usage.json. */
	function upload(id: number, createdAt: string, content: unknown = usage) {
		artifacts.push({
			id,
			name: "agent-usage",
			createdAt: Date.parse(createdAt),
			expired: false,
		});
		archives[id] = zipOf({ "usage.json": JSON.stringify(content) });
	}

	function usageRows() {
		return sqlite
			.prepare(
				"SELECT source, thread_id, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, run_id, run_attempt FROM llm_usage ORDER BY id",
			)
			.all();
	}

	it("completed で run の artifact から usage を読み、スレッドの issue-worker の行として1度だけ残す", async () => {
		upload(9, "2026-12-01T00:10:00Z");
		const completed = workflowRun("completed");
		const res = await post("workflow_run", completed);
		expect(await res.json()).toEqual({ status: "delivered" });
		await post("workflow_run", completed);
		expect(usageRows()).toEqual([
			{
				source: "issue-worker",
				thread_id: THREAD,
				repo: "omni-stove/agent",
				issue_number: 4,
				model: "claude-opus-5-5",
				input_tokens: 1000,
				output_tokens: 200,
				cache_read_tokens: 3000,
				cache_write_tokens: 400,
				cost_usd: 0.5,
				run_id: "123",
				run_attempt: 1,
			},
		]);
	});

	it("再実行では、その attempt が始まった後の artifact だけを読む", async () => {
		upload(9, "2026-12-01T00:10:00Z", { ...usage, input_tokens: 1 });
		await post("workflow_run", workflowRun("completed"));
		await post(
			"workflow_run",
			workflowRun("completed", {
				attempt: 2,
				startedAt: "2026-12-01T01:00:00Z",
			}),
		);
		upload(10, "2026-12-01T02:10:00Z", { ...usage, input_tokens: 2 });
		await post(
			"workflow_run",
			workflowRun("completed", {
				attempt: 3,
				startedAt: "2026-12-01T02:00:00Z",
			}),
		);
		expect(
			usageRows().map((row) => [row.run_attempt, row.input_tokens]),
		).toEqual([
			[1, 1],
			[3, 2],
		]);
	});

	it("スレッドの無い Issue の run も thread_id なしで残す", async () => {
		upload(9, "2026-12-01T00:10:00Z");
		const res = await post(
			"workflow_run",
			workflowRun("completed", { title: "issue-worker #8 implementation" }),
		);
		expect(await res.json()).toEqual({ status: "ignored" });
		expect(usageRows()).toMatchObject([{ thread_id: null, issue_number: 8 }]);
	});

	it("artifact が無い run や planner の run では何も残さない", async () => {
		await post("workflow_run", workflowRun("completed"));
		upload(9, "2026-12-01T00:10:00Z");
		await post(
			"workflow_run",
			workflowRun("completed", { title: "planner #3 planning" }),
		);
		expect(usageRows()).toEqual([]);
	});

	it("usage が読めなくてもログに出すだけで、run はスレッドに渡す", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		upload(9, "2026-12-01T00:10:00Z", { model: "claude-opus-5-5" });
		const res = await post("workflow_run", workflowRun("completed"));
		expect(await res.json()).toEqual({ status: "delivered" });
		expect(events.map(({ event }) => event.kind)).toEqual(["run_finished"]);
		expect(usageRows()).toEqual([]);
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("reading the run's usage failed"),
			expect.any(Error),
		);
		error.mockRestore();
	});
});
