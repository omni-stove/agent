import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { GitHubError } from "../github/errors";
import type { Locale } from "../i18n/locale";
import { D1IssueThreadLookup, D1ManualIssueWatch } from "../notify/issue-links";
import { D1RunLedger } from "../notify/runs";
import { fakeGitHubOperations } from "../questions/thread.test-helper";
import type { GitHubOperations, RepoName } from "../types";
import {
	type ReconcileDeps,
	type ReconcileReport,
	reconcile,
} from "./reconcile";

/** The text of the only `message` notice of `report`, written in `locale`. */
function messageText(report: ReconcileReport, locale: Locale): string {
	const notice = report.threads
		.flatMap((thread) => thread.notices)
		.find((found) => found.kind === "message");
	if (notice?.kind !== "message") {
		throw new Error("no message notice");
	}
	return notice.text(locale);
}

const REPO: RepoName = "omni-stove/agent";
const THREAD = "slack:C1:1.0";
const OTHER_THREAD = "slack:C1:2.0";
const MINUTE = 60_000;

let now: number;
let ledger: D1RunLedger;
let links: D1IssueThreadLookup;
let manuals: D1ManualIssueWatch;
let fake: ReturnType<typeof fakeGitHubOperations>;
let github: GitHubOperations;

beforeEach(async () => {
	const d1 = fakeD1();
	now = 1_000_000;
	ledger = new D1RunLedger(d1.db, () => now);
	links = new D1IssueThreadLookup(d1.db, () => now);
	manuals = new D1ManualIssueWatch(d1.db, () => now);
	fake = fakeGitHubOperations();
	github = fake.github;
	const thread = d1.sqlite.prepare(
		"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES (?, ?, ?, 0, 0)",
	);
	thread.run(THREAD, REPO, 3);
	thread.run(OTHER_THREAD, REPO, 8);
	await links.link({
		threadId: THREAD,
		repo: REPO,
		parentIssueNumber: 3,
		issues: [
			{ issueNumber: 4, kind: "child" },
			{ issueNumber: 5, kind: "child" },
			{ issueNumber: 6, kind: "manual" },
		],
	});
	await links.link({
		threadId: OTHER_THREAD,
		repo: REPO,
		parentIssueNumber: 8,
		issues: [{ issueNumber: 9, kind: "child" }],
	});
});

function deps(): ReconcileDeps {
	return { ledger, links, manuals, github, now: () => now };
}

function hold(
	issue: number,
	state: "open" | "closed",
	reason: "completed" | "not_planned" = "completed",
) {
	fake.issues.set(`${REPO}#${issue}`, {
		state,
		closeReason: state === "closed" ? reason : null,
		labels: [],
	});
}

async function label(issue: number) {
	if (!fake.issues.has(`${REPO}#${issue}`)) {
		hold(issue, "open");
	}
	await ledger.expect({
		repo: REPO,
		issueNumber: issue,
		workflow: "issue-worker",
	});
}

async function startRun(issue: number, runId: string) {
	await label(issue);
	await ledger.start({
		repo: REPO,
		issueNumber: issue,
		workflow: "issue-worker",
		runId,
		runAttempt: 1,
		displayTitle: `issue-worker #${issue}`,
	});
}

describe("reconcile: 終わりの通知が来ない run", () => {
	it("GitHub では失敗で終わった running の run を finished にし、失敗をそのスレッドに返す", async () => {
		await startRun(4, "10");
		fake.runs.set(`${REPO}/10`, {
			status: "completed",
			conclusion: "failure",
			runAttempt: 1,
		});
		now += 5 * MINUTE;

		const report = await reconcile(deps());

		expect(await ledger.find("10")).toMatchObject({
			status: "finished",
			conclusion: "failure",
			finishedAt: now,
		});
		expect(report).toEqual({
			threads: [
				{
					threadId: THREAD,
					notices: [
						{
							kind: "run_finished",
							issue: expect.objectContaining({
								repo: REPO,
								issueNumber: 4,
								threadId: THREAD,
							}),
							event: {
								kind: "run_finished",
								deliveryId: "reconcile:10:1",
								repo: REPO,
								issueNumber: 4,
								workflow: "issue-worker",
								runId: "10",
								runAttempt: 1,
								runUrl: `https://github.com/${REPO}/actions/runs/10`,
								conclusion: "failure",
							},
						},
					],
				},
			],
			idle: true,
			failures: 0,
		});
	});

	it("まだ動いている run はそのままにし、照合を続ける", async () => {
		await startRun(4, "10");
		fake.runs.set(`${REPO}/10`, { status: "in_progress", conclusion: null });

		const report = await reconcile(deps());

		expect(report).toEqual({ threads: [], idle: false, failures: 0 });
		expect(await ledger.find("10")).toMatchObject({ status: "running" });
	});

	it("GitHub の再実行の回数で終わりを記録する", async () => {
		await startRun(4, "10");
		fake.runs.set(`${REPO}/10`, {
			status: "completed",
			conclusion: "success",
			runAttempt: 2,
		});

		const report = await reconcile(deps());

		expect(await ledger.find("10")).toMatchObject({
			status: "finished",
			runAttempt: 2,
			conclusion: "success",
		});
		expect(report.threads[0]?.notices[0]).toMatchObject({
			kind: "run_finished",
			event: { runAttempt: 2, conclusion: "success" },
		});
	});

	it("GitHub に無い run は終わったものとして扱い、スレッドには知らせない", async () => {
		await startRun(4, "10");

		const report = await reconcile(deps());

		expect(await ledger.find("10")).toMatchObject({
			status: "finished",
			conclusion: null,
		});
		expect(report.idle).toBe(true);
		expect(report.threads).toEqual([]);
	});

	it("1件の GitHub の失敗で他の照合を止めず、失敗した run は次に回す", async () => {
		await startRun(4, "10");
		await startRun(9, "11");
		fake.runs.set(`${REPO}/11`, {
			status: "completed",
			conclusion: "cancelled",
		});
		github = {
			...fake.github,
			async getWorkflowRun(input) {
				if (input.runId === "10") {
					throw new GitHubError(
						"run 10 の状態の取得",
						"run 10 の状態の取得に失敗しました",
						502,
						"GET /repos/omni-stove/agent/actions/runs/10 → 502",
					);
				}
				return fake.github.getWorkflowRun(input);
			},
		};

		const report = await reconcile(deps());

		expect(report.failures).toBe(1);
		expect(report.idle).toBe(false);
		expect(report.threads).toEqual([
			{
				threadId: OTHER_THREAD,
				notices: [
					expect.objectContaining({
						kind: "run_finished",
						event: expect.objectContaining({
							runId: "11",
							conclusion: "cancelled",
						}),
					}),
				],
			},
		]);
		expect(await ledger.find("10")).toMatchObject({ status: "running" });
	});
});

describe("reconcile: 起動しない workflow", () => {
	it("ラベルから11分たった expected は「起動しない」を返す", async () => {
		await label(4);
		now += 11 * MINUTE;

		const report = await reconcile(deps());

		expect(report.threads).toEqual([
			{
				threadId: THREAD,
				notices: [
					expect.objectContaining({
						kind: "message",
						reason: "not_started",
						issue: expect.objectContaining({ issueNumber: 4 }),
					}),
				],
			},
		]);
		expect(messageText(report, "ja")).toContain("分たっても起動しない");
		expect(messageText(report, "en")).not.toMatch(/[ぁ-ん]/);
		expect(report.idle).toBe(true);
	});

	it("ラベルから9分の expected には何も返さない", async () => {
		await label(4);
		now += 9 * MINUTE;

		const report = await reconcile(deps());

		expect(report).toEqual({ threads: [], idle: false, failures: 0 });
	});

	it("起動していないことは1度だけ知らせ、付け直すとまた待つ", async () => {
		await label(4);
		now += 11 * MINUTE;
		await reconcile(deps());
		now += 5 * MINUTE;
		expect((await reconcile(deps())).threads).toEqual([]);

		await label(4);
		expect((await reconcile(deps())).idle).toBe(false);
		now += 10 * MINUTE;
		expect((await reconcile(deps())).threads).toHaveLength(1);
	});

	it("閉じられた issue の expected は知らせずに、以後は待たない", async () => {
		await label(4);
		hold(4, "closed", "not_planned");
		now += 11 * MINUTE;

		const report = await reconcile(deps());

		expect(report).toEqual({ threads: [], idle: true, failures: 0 });
	});

	it("GitHub に無い issue の expected は知らせずに、以後は待たない", async () => {
		await label(4);
		fake.issues.delete(`${REPO}#4`);
		now += 11 * MINUTE;

		const report = await reconcile(deps());

		expect(report).toEqual({ threads: [], idle: true, failures: 0 });
	});

	it("スレッドごとにまとめて返す", async () => {
		await label(4);
		await label(5);
		await label(9);
		now += 11 * MINUTE;

		const report = await reconcile(deps());

		expect(
			report.threads.map((thread) => [
				thread.threadId,
				thread.notices.map((notice) => notice.issue.issueNumber),
			]),
		).toEqual([
			[THREAD, [4, 5]],
			[OTHER_THREAD, [9]],
		]);
	});
});

describe("reconcile: Issue の状態のずれ", () => {
	function closes() {
		return fake.calls.filter((call) => call.method === "closeIssue");
	}

	beforeEach(() => {
		hold(4, "closed");
		hold(5, "closed");
	});

	it("GitHub で閉じられた manual の親を閉じ、そのスレッドに知らせる", async () => {
		hold(6, "closed");
		hold(3, "open");

		const report = await reconcile(deps());

		expect(closes()).toEqual([
			{
				method: "closeIssue",
				input: { repo: REPO, issue: 3, reason: "completed" },
			},
		]);
		expect(report.threads).toEqual([
			{
				threadId: THREAD,
				notices: [
					expect.objectContaining({
						kind: "message",
						reason: "parent_closed",
						issue: expect.objectContaining({ issueNumber: 6, kind: "manual" }),
					}),
				],
			},
		]);

		fake.calls.length = 0;
		expect((await reconcile(deps())).threads).toEqual([]);
		expect(fake.calls).toEqual([]);
	});

	it("子 Issue が開いている間は manual が閉じても親を閉じず、子がすべて閉じたら閉じる", async () => {
		hold(6, "closed");
		hold(3, "open");
		hold(5, "open");

		expect((await reconcile(deps())).threads).toEqual([]);
		expect(closes()).toEqual([]);

		hold(5, "closed");
		const report = await reconcile(deps());
		expect(closes()).toEqual([
			{
				method: "closeIssue",
				input: { repo: REPO, issue: 3, reason: "completed" },
			},
		]);
		expect(report.threads).toHaveLength(1);
	});

	it("やめたとして閉じられた manual の親は、やめたとして閉じる", async () => {
		hold(6, "closed", "not_planned");
		hold(3, "open");

		await reconcile(deps());

		expect(closes()).toEqual([
			{
				method: "closeIssue",
				input: { repo: REPO, issue: 3, reason: "not_planned" },
			},
		]);
	});

	it("開いている manual はそのままにし、次も確かめる", async () => {
		hold(6, "open");
		hold(3, "open");

		expect((await reconcile(deps())).threads).toEqual([]);
		fake.calls.length = 0;
		await reconcile(deps());
		expect(fake.calls).toEqual([
			{ method: "getIssue", input: { repo: REPO, issue: 6 } },
		]);
		expect(closes()).toEqual([]);
	});

	it("親がもう閉じていれば何もせず、以後は確かめない", async () => {
		hold(6, "closed");
		hold(3, "closed");

		expect((await reconcile(deps())).threads).toEqual([]);
		expect(closes()).toEqual([]);
		fake.calls.length = 0;
		await reconcile(deps());
		expect(fake.calls).toEqual([]);
	});

	it("親を閉じられなければ失敗として数え、次に確かめ直す", async () => {
		hold(6, "closed");
		hold(3, "open");
		github = {
			...fake.github,
			async closeIssue() {
				throw new GitHubError(
					"#3 を閉じる",
					"#3 を閉じるのに失敗しました",
					500,
					"PATCH → 500",
				);
			},
		};

		const report = await reconcile(deps());
		expect(report).toMatchObject({ threads: [], failures: 1 });

		github = fake.github;
		expect((await reconcile(deps())).threads).toHaveLength(1);
	});
});
