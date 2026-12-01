import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import type { RunWorkflow } from "../types";
import { D1RunLedger } from "./runs";

let sqlite: DatabaseSync;
let now: number;
let ledger: D1RunLedger;

beforeEach(() => {
	const d1 = fakeD1();
	sqlite = d1.sqlite;
	now = 1_000;
	ledger = new D1RunLedger(d1.db, () => now);
});

const issue = {
	repo: "omni-stove/agent" as const,
	issueNumber: 4,
	workflow: "issue-worker" as RunWorkflow,
};

function rows() {
	return sqlite
		.prepare(
			"SELECT issue_number, workflow, run_id, status, labeled_at, started_at, finished_at FROM runs ORDER BY id",
		)
		.all();
}

describe("D1RunLedger", () => {
	it("ラベルを付けた run は expected → running → finished と進む", async () => {
		const expected = await ledger.expect(issue);
		expect(expected).toMatchObject({
			status: "expected",
			runId: null,
			labeledAt: 1_000,
		});

		now = 2_000;
		const running = await ledger.start({ ...issue, runId: "10" });
		expect(running).toMatchObject({
			id: expected.id,
			status: "running",
			runId: "10",
			labeledAt: 1_000,
			startedAt: 2_000,
		});

		now = 3_000;
		const finished = await ledger.finish({ ...issue, runId: "10" });
		expect(finished).toMatchObject({
			id: expected.id,
			status: "finished",
			startedAt: 2_000,
			finishedAt: 3_000,
		});
		expect(rows()).toHaveLength(1);
	});

	it("開始を待っている Issue にラベルを付け直しても行は増やさず、時刻だけ進める", async () => {
		await ledger.expect(issue);
		now = 5_000;
		const again = await ledger.expect({ ...issue, repo: "Omni-Stove/Agent" });
		expect(again.labeledAt).toBe(5_000);
		await ledger.expect({ ...issue, workflow: "planner" });
		expect(rows()).toHaveLength(2);
	});

	it("終わった run のある Issue に付け直すと、次の run を待つ行を作る", async () => {
		await ledger.expect(issue);
		await ledger.start({ ...issue, runId: "10" });
		await ledger.finish({ ...issue, runId: "10" });
		const next = await ledger.expect(issue);
		expect(next.status).toBe("expected");
		expect(rows()).toHaveLength(2);
	});

	it("手で付けたラベルの run は開始の通知から running で作る", async () => {
		const run = await ledger.start({ ...issue, runId: "10" });
		expect(run).toMatchObject({
			status: "running",
			labeledAt: null,
			startedAt: 1_000,
		});
	});

	it("同じ開始の通知が2度届いても1行のまま、時刻も変えない", async () => {
		await ledger.expect(issue);
		const first = await ledger.start({ ...issue, runId: "10" });
		now = 9_000;
		const second = await ledger.start({ ...issue, runId: "10" });
		expect(second).toEqual(first);
		expect(rows()).toHaveLength(1);
	});

	it("run が動いている間に付け直したラベルは、その run に取られず次を待つ", async () => {
		await ledger.expect(issue);
		await ledger.start({ ...issue, runId: "10" });
		await ledger.expect(issue);
		await ledger.start({ ...issue, runId: "10" });
		await ledger.finish({ ...issue, runId: "10" });
		expect(rows().map((row) => row.status)).toEqual(["finished", "expected"]);
	});

	it("開始の通知を取りこぼした run は、待っていた行を直接 finished にする", async () => {
		await ledger.expect(issue);
		const run = await ledger.finish({ ...issue, runId: "10" });
		expect(run).toMatchObject({
			status: "finished",
			runId: "10",
			labeledAt: 1_000,
			startedAt: null,
			finishedAt: 1_000,
		});
		expect(rows()).toHaveLength(1);
	});

	it("待っていた行も無ければ、終わりの通知から finished で作る", async () => {
		const run = await ledger.finish({ ...issue, runId: "10" });
		expect(run).toMatchObject({
			status: "finished",
			labeledAt: null,
			startedAt: null,
		});
	});

	it("終わった後に届いた開始や2度目の終わりは、行を変えない", async () => {
		await ledger.start({ ...issue, runId: "10" });
		now = 2_000;
		const finished = await ledger.finish({ ...issue, runId: "10" });
		now = 3_000;
		expect(await ledger.start({ ...issue, runId: "10" })).toEqual(finished);
		expect(await ledger.finish({ ...issue, runId: "10" })).toEqual(finished);
		expect(rows()).toHaveLength(1);
	});

	it("照合は終わっていない run だけを古い順に引き、件数を数える", async () => {
		await ledger.expect(issue);
		await ledger.start({ ...issue, issueNumber: 5, runId: "11" });
		await ledger.start({ ...issue, issueNumber: 6, runId: "12" });
		await ledger.finish({ ...issue, issueNumber: 6, runId: "12" });
		const active = await ledger.active();
		expect(active.map((run) => [run.issueNumber, run.status])).toEqual([
			[4, "expected"],
			[5, "running"],
		]);
		expect(await ledger.activeCount()).toBe(2);
	});

	it("起動していないと知らせた expected は照合の対象から外れ、付け直すと戻る", async () => {
		const expected = await ledger.expect(issue);
		now = 2_000;
		const marked = await ledger.markStalled({
			id: expected.id,
			labeledAt: 1_000,
		});
		expect(marked).toMatchObject({ status: "expected", stalledAt: 2_000 });
		expect(await ledger.active()).toEqual([]);
		expect(await ledger.activeCount()).toBe(0);
		expect(
			await ledger.markStalled({ id: expected.id, labeledAt: 1_000 }),
		).toBeNull();

		now = 3_000;
		const relabelled = await ledger.expect(issue);
		expect(relabelled).toMatchObject({ labeledAt: 3_000, stalledAt: null });
		expect(await ledger.activeCount()).toBe(1);
	});

	it("照合が見た後に付け直された expected には印を付けない", async () => {
		const expected = await ledger.expect(issue);
		now = 2_000;
		await ledger.expect(issue);
		expect(
			await ledger.markStalled({ id: expected.id, labeledAt: 1_000 }),
		).toBeNull();
		expect(await ledger.activeCount()).toBe(1);
	});

	it("印の付いた expected も、遅れて始まった run が引き取る", async () => {
		const expected = await ledger.expect(issue);
		await ledger.markStalled({ id: expected.id, labeledAt: 1_000 });
		now = 2_000;
		const running = await ledger.start({ ...issue, runId: "10" });
		expect(running).toMatchObject({
			id: expected.id,
			status: "running",
			stalledAt: null,
		});
		expect(await ledger.activeCount()).toBe(1);
	});

	it("Issue ごとの実行中は、その Issue の終わっていない run だけを repo の大文字小文字を問わず引く", async () => {
		await ledger.start({ ...issue, workflow: "planner", runId: "9" });
		await ledger.finish({ ...issue, workflow: "planner", runId: "9" });
		await ledger.start({ ...issue, runId: "10" });
		await ledger.expect({ ...issue, issueNumber: 5 });
		const stalled = await ledger.expect({ ...issue, issueNumber: 6 });
		await ledger.markStalled({ id: stalled.id, labeledAt: 1_000 });

		const onFour = await ledger.activeOn({
			repo: "Omni-Stove/Agent",
			issueNumber: 4,
		});
		expect(onFour.map((run) => [run.runId, run.status])).toEqual([
			["10", "running"],
		]);
		expect(
			(await ledger.activeOn({ repo: issue.repo, issueNumber: 5 })).map(
				(run) => run.status,
			),
		).toEqual(["expected"]);
		expect(await ledger.activeOn({ repo: issue.repo, issueNumber: 6 })).toEqual(
			[],
		);
		expect(
			await ledger.activeOn({ repo: "omni-stove/other", issueNumber: 4 }),
		).toEqual([]);
	});

	it("何も無ければ照合の対象は空で 0 件", async () => {
		expect(await ledger.active()).toEqual([]);
		expect(await ledger.activeCount()).toBe(0);
	});

	it("run ID で引き、無ければ null を返す", async () => {
		await ledger.start({ ...issue, runId: "10" });
		expect(await ledger.find("10")).toMatchObject({
			issueNumber: 4,
			status: "running",
		});
		expect(await ledger.find("11")).toBeNull();
	});
});

describe("D1RunLedger と workflow_run", () => {
	const run = {
		...issue,
		runId: "10",
		runAttempt: 1,
		displayTitle: "issue-worker #4",
	};

	function workflowColumns() {
		return sqlite
			.prepare(
				"SELECT status, run_attempt, display_title, conclusion, started_at, finished_at FROM runs ORDER BY id",
			)
			.all();
	}

	it("requested・in_progress・completed で回数・表示名・結論を書いて進む", async () => {
		await ledger.expect(issue);
		now = 2_000;
		await ledger.start(run);
		now = 2_500;
		const progressing = await ledger.start(run);
		expect(progressing).toMatchObject({
			status: "running",
			startedAt: 2_000,
			runAttempt: 1,
			displayTitle: "issue-worker #4",
		});
		now = 3_000;
		const finished = await ledger.finish({ ...run, conclusion: "success" });
		expect(finished).toMatchObject({
			status: "finished",
			labeledAt: 1_000,
			startedAt: 2_000,
			finishedAt: 3_000,
			conclusion: "success",
		});
		expect(rows()).toHaveLength(1);
	});

	it("completed が requested より先に届いても、後の requested で戻さない", async () => {
		await ledger.expect(issue);
		await ledger.finish({ ...run, conclusion: "failure" });
		now = 2_000;
		await ledger.start(run);
		expect(workflowColumns()).toEqual([
			{
				status: "finished",
				run_attempt: 1,
				display_title: "issue-worker #4",
				conclusion: "failure",
				started_at: null,
				finished_at: 1_000,
			},
		]);
	});

	it("再実行は終わった行を running に戻し、その completed でまた閉じる", async () => {
		await ledger.start(run);
		await ledger.finish({ ...run, conclusion: "failure" });
		now = 5_000;
		const rerun = await ledger.start({ ...run, runAttempt: 2 });
		expect(rerun).toMatchObject({
			status: "running",
			runAttempt: 2,
			startedAt: 5_000,
			finishedAt: null,
			conclusion: null,
		});
		now = 6_000;
		await ledger.finish({ ...run, runAttempt: 2, conclusion: "success" });
		expect(workflowColumns()).toEqual([
			{
				status: "finished",
				run_attempt: 2,
				display_title: "issue-worker #4",
				conclusion: "success",
				started_at: 5_000,
				finished_at: 6_000,
			},
		]);
	});

	it("前の回の遅れた requested や completed では、今の回の行を変えない", async () => {
		await ledger.start({ ...run, runAttempt: 2 });
		const late = await ledger.finish({ ...run, conclusion: "failure" });
		expect(late).toMatchObject({ status: "running", runAttempt: 2 });
		await ledger.finish({ ...run, runAttempt: 2, conclusion: "success" });
		const again = await ledger.start(run);
		expect(again).toMatchObject({
			status: "finished",
			runAttempt: 2,
			conclusion: "success",
		});
	});

	it("再実行の requested を取りこぼしても、その completed で結論を書き換える", async () => {
		await ledger.start(run);
		await ledger.finish({ ...run, conclusion: "failure" });
		now = 7_000;
		await ledger.finish({ ...run, runAttempt: 2, conclusion: "success" });
		expect(workflowColumns()).toEqual([
			{
				status: "finished",
				run_attempt: 2,
				display_title: "issue-worker #4",
				conclusion: "success",
				started_at: null,
				finished_at: 7_000,
			},
		]);
	});

	it("回数を知らない result は、running の行を変えず finished の行も戻さない", async () => {
		await ledger.start(run);
		const before = await ledger.find("10");
		now = 2_000;
		expect(await ledger.start({ ...issue, runId: "10" })).toEqual(before);
		const finished = await ledger.finish({ ...run, conclusion: "success" });
		expect(await ledger.start({ ...issue, runId: "10" })).toEqual(finished);
	});
});
