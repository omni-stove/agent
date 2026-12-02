import { describe, expect, it } from "vitest";
import { GitHubError } from "../../github/errors";
import { fakeMetrics } from "../../metrics/fake-metrics.test-helper";
import { ThreadStore } from "../../questions/store";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	insertRequest,
	mallory,
	threadDatabase,
} from "../../questions/thread.test-helper";
import { ToolRegistry } from "../../tools";
import type {
	GitHubOperations,
	IssueRunLookup,
	RunRecord,
	ToolContext,
} from "../../types";
import { NOT_REGISTERED_REASON } from "../../users/access";
import { ToolError } from "../errors";
import { readTreeTool } from "./read-tree";
import { RETRY_HEADING, retryTool } from "./retry";

const REPO = "omni-stove/agent" as const;

// The GitHubOperations methods that change something on GitHub.
const WRITES = new Set<string>([
	"createIssue",
	"commentOnIssue",
	"addLabels",
	"removeLabel",
	"openPullRequest",
	"updateIssueBody",
	"removeSubIssue",
	"closeIssue",
]);

function runOn(
	issueNumber: number,
	status: "expected" | "running",
	runId: string | null = null,
): RunRecord {
	return {
		id: issueNumber,
		repo: REPO,
		issueNumber,
		workflow: "issue-worker",
		runId,
		status,
		labeledAt: 0,
		startedAt: status === "running" ? 0 : null,
		finishedAt: null,
		displayTitle: null,
		runAttempt: null,
		conclusion: null,
		stalledAt: null,
	};
}

/**
 * A thread whose request is filed as parent #42 on omni-stove/agent. With `children`, #42 has sub-issues:
 * #43 (implementation, issue-worker running), #44 (no label, blocked by #43), #45 (manual, blocked by #43 and
 * #44) and #46 (bug, closed as completed). Without, #42 itself carries `implementation`.
 */
function setup(options: { children: boolean }) {
	const run = threadDatabase();
	const store = new ThreadStore(run);
	insertRequest(run, "filed");
	const fake = fakeGitHubOperations();
	const failAddLabels: GitHubError[] = [];
	const github: GitHubOperations = {
		...fake.github,
		async addLabels(input) {
			await fake.github.addLabels(input);
			const failure = failAddLabels.shift();
			if (failure !== undefined) {
				throw failure;
			}
		},
	};
	const active: RunRecord[] = [];
	const runs: IssueRunLookup = {
		async activeOn(input) {
			return active.filter(
				(r) =>
					r.repo.toLowerCase() === input.repo.toLowerCase() &&
					r.issueNumber === input.issueNumber,
			);
		},
	};
	if (options.children) {
		fake.issues.set(`${REPO}#42`, {
			state: "open",
			closeReason: null,
			labels: [],
		});
		fake.issues.set(`${REPO}#43`, {
			state: "open",
			closeReason: null,
			labels: ["implementation"],
			title: "設定画面を作る",
		});
		fake.issues.set(`${REPO}#44`, {
			state: "open",
			closeReason: null,
			labels: [],
			title: "通知を送る",
		});
		fake.issues.set(`${REPO}#45`, {
			state: "open",
			closeReason: null,
			labels: ["manual"],
			title: "本番で確かめる",
		});
		fake.issues.set(`${REPO}#46`, {
			state: "closed",
			closeReason: "completed",
			labels: ["bug"],
			title: "古い通知を消す",
		});
		fake.subIssues.set(
			`${REPO}#42`,
			[43, 44, 45, 46].map((number) => ({ repo: REPO, number })),
		);
		fake.blockedBy.set(`${REPO}#44`, [{ repo: REPO, number: 43 }]);
		fake.blockedBy.set(`${REPO}#45`, [
			{ repo: REPO, number: 43 },
			{ repo: REPO, number: 44 },
		]);
		fake.blockedBy.set(`${REPO}#46`, [{ repo: REPO, number: 43 }]);
		active.push(runOn(43, "running", "900"));
	} else {
		fake.issues.set(`${REPO}#42`, {
			state: "open",
			closeReason: null,
			labels: ["implementation"],
		});
	}
	const metrics = fakeMetrics();
	const deps = {
		store,
		github,
		runs,
		users: fakeUsers(),
		events: metrics.eventLog,
	};
	const context = (user = alice) =>
		({ threadId: "slack:C1:1.0", user }) as unknown as ToolContext;
	const writes = () => fake.calls.filter((call) => WRITES.has(call.method));
	return {
		...fake,
		run,
		store,
		active,
		failAddLabels,
		metrics,
		events: metrics.events,
		readTree: readTreeTool(deps),
		retry: retryTool(deps),
		context,
		writes,
	};
}

async function refused(promise: Promise<unknown>): Promise<ToolError> {
	const error = await promise.then(
		() => {
			throw new Error("expected the tool to refuse");
		},
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ToolError);
	return error as ToolError;
}

describe("read_tree", () => {
	it("子のある依頼は、親と子を1行ずつ並べ、manual Issue を「あなたの番」に分けて書く", async () => {
		const { readTree, context, writes } = setup({ children: true });
		const output = await readTree.run({}, context());
		expect(output.reply).toBe(
			[
				"依頼 omni-stove/agent#42（起票済み）",
				"- 親 #42: open",
				"- #43 設定画面を作る: open / ラベル implementation / issue-worker 実行中（https://github.com/omni-stove/agent/actions/runs/900）",
				"- #44 通知を送る: open / 待ち #43",
				"- #46 古い通知を消す: closed（完了） / ラベル bug",
				"",
				"あなたの番:",
				"- #45 本番で確かめる: open / ラベル manual / 待ち #43, #44",
			].join("\n"),
		);
		expect(output.parent_issue_url).toBe(
			"https://github.com/omni-stove/agent/issues/42",
		);
		expect(output.issues.map((issue) => [issue.issue, issue.kind])).toEqual([
			["#42", "parent"],
			["#43", "child"],
			["#44", "child"],
			["#45", "manual"],
			["#46", "child"],
		]);
		expect(output.issues[1]).toMatchObject({
			runs: ["issue-worker running"],
			waiting_for: [],
		});
		expect(output.issues[4]).toMatchObject({
			state: "closed",
			close_reason: "completed",
			waiting_for: [],
		});
		expect(writes()).toEqual([]);
	});

	it("子の無い依頼は親だけを返す", async () => {
		const { readTree, context, active } = setup({ children: false });
		active.push(runOn(42, "expected"));
		const output = await readTree.run({}, context());
		expect(output.reply).toBe(
			[
				"依頼 omni-stove/agent#42（起票済み）",
				"- 親 #42: open / ラベル implementation / issue-worker 起動待ち",
			].join("\n"),
		);
		expect(output.issues).toHaveLength(1);
	});

	it("manual Issue が無ければ「あなたの番: なし」と書く", async () => {
		const { readTree, context, subIssues } = setup({ children: true });
		subIssues.set(`${REPO}#42`, [{ repo: REPO, number: 43 }]);
		const output = await readTree.run({}, context());
		expect(output.reply.split("\n").slice(-2)).toEqual([
			"",
			"あなたの番: なし",
		]);
	});

	it("起票した依頼の無いスレッドでは断る", async () => {
		const run = threadDatabase();
		const fake = fakeGitHubOperations();
		const tool = readTreeTool({
			store: new ThreadStore(run),
			github: fake.github,
			users: fakeUsers(),
			runs: { activeOn: async () => [] },
		});
		const error = await refused(
			tool.run({}, { user: alice } as unknown as ToolContext),
		);
		expect(error.message).toBe("このスレッドには起票した依頼がありません");
		expect(fake.calls).toEqual([]);
	});

	it("未登録のユーザーには GitHub を読まずに断る", async () => {
		const { readTree, context, calls } = setup({ children: true });
		const error = await refused(readTree.run({}, context(mallory)));
		expect(error.message).toBe(NOT_REGISTERED_REASON);
		expect(calls).toEqual([]);
	});
});

describe("retry", () => {
	it("strict な tool として登録できる", () => {
		const { retry } = setup({ children: true });
		const [definition] = new ToolRegistry().register(retry).definitions();
		expect(definition).toMatchObject({
			name: "retry",
			strict: true,
			input_schema: {
				required: ["issue_number", "instruction"],
				additionalProperties: false,
			},
		});
	});

	it("指示があれば Issue と開いている PR にコメントしてから、ラベルを外して付け直す", async () => {
		const { retry, context, writes, active, openPulls, events } = setup({
			children: true,
		});
		active.length = 0;
		openPulls.set(`${REPO}#43`, [{ repo: REPO, number: 50 }]);
		const output = await retry.run(
			{
				issue_number: 43,
				instruction: "  権限を直したので、もう一度読み直して  ",
			},
			context(),
		);
		const body = [
			RETRY_HEADING,
			"",
			"スレッドで worker のやり直しを頼まれました。次の指示を前提に続けてください。",
			"",
			"権限を直したので、もう一度読み直して",
			"",
			"- 依頼者: alice-gh",
			"",
		].join("\n");
		expect(writes()).toEqual([
			{
				method: "commentOnIssue",
				input: { repo: REPO, issue: 43, body },
			},
			{
				method: "commentOnIssue",
				input: { repo: REPO, issue: 50, body },
			},
			{
				method: "removeLabel",
				input: { repo: REPO, issue: 43, label: "implementation" },
			},
			{
				method: "addLabels",
				input: { repo: REPO, issue: 43, labels: ["implementation"] },
			},
		]);
		expect(output).toEqual({
			reply:
				"#43 の worker を指示つきでやり直します（implementation）: https://github.com/omni-stove/agent/issues/43",
			issue_url: "https://github.com/omni-stove/agent/issues/43",
			label: "implementation",
			comment_urls: [
				"https://github.com/omni-stove/agent/issues/43#issuecomment-1",
				"https://github.com/omni-stove/agent/issues/50#issuecomment-1",
			],
		});
		expect(events).toEqual([
			{
				threadId: "slack:C1:1.0",
				repo: REPO,
				issueNumber: 42,
				kind: "retried",
				detail: { issue: 43, label: "implementation", instructed: true },
			},
		]);
	});

	it("記録に失敗してもやり直す", async () => {
		const { retry, context, writes, metrics } = setup({ children: false });
		metrics.failing = true;
		const output = await retry.run(
			{ issue_number: 42, instruction: null },
			context(),
		);
		expect(output.label).toBe("implementation");
		expect(writes().map((call) => call.method)).toEqual([
			"removeLabel",
			"addLabels",
		]);
	});

	it("子の無い依頼は親 Issue のラベルを付け直し、指示が無ければコメントしない", async () => {
		const { retry, context, writes, calls } = setup({ children: false });
		const output = await retry.run(
			{ issue_number: 42, instruction: null },
			context(),
		);
		expect(writes()).toEqual([
			{
				method: "removeLabel",
				input: { repo: REPO, issue: 42, label: "implementation" },
			},
			{
				method: "addLabels",
				input: { repo: REPO, issue: 42, labels: ["implementation"] },
			},
		]);
		expect(calls.map((call) => call.method)).not.toContain(
			"listOpenPullRequestsClosing",
		);
		expect(output.reply).toBe(
			"#42 の worker をやり直します（implementation）: https://github.com/omni-stove/agent/issues/42",
		);
		expect(output.comment_urls).toEqual([]);
	});

	describe("断って GitHub に何も書かない", () => {
		it("実行中の run がある Issue", async () => {
			const { retry, context, writes } = setup({ children: true });
			const error = await refused(
				retry.run({ issue_number: 43, instruction: "直して" }, context()),
			);
			expect(error.message).toBe(
				"#43 では issue-worker が実行中です（https://github.com/omni-stove/agent/actions/runs/900）。終わってからやり直してください",
			);
			expect(writes()).toEqual([]);
		});

		it("起動を待っている run がある Issue", async () => {
			const { retry, context, writes, active } = setup({ children: false });
			active.push(runOn(42, "expected"));
			const error = await refused(
				retry.run({ issue_number: 42, instruction: null }, context()),
			);
			expect(error.message).toMatch(
				/^#42 は issue-worker の起動を待っています/,
			);
			expect(writes()).toEqual([]);
		});

		it("閉じている Issue", async () => {
			const { retry, context, writes } = setup({ children: true });
			const error = await refused(
				retry.run({ issue_number: 46, instruction: "直して" }, context()),
			);
			expect(error.message).toMatch(/^#46 は閉じているため、やり直せません/);
			expect(writes()).toEqual([]);
		});

		it("blocked by を待っていて Worker のラベルが無い Issue", async () => {
			const { retry, context, writes } = setup({ children: true });
			const error = await refused(
				retry.run({ issue_number: 44, instruction: "直して" }, context()),
			);
			expect(error.message).toBe(
				"#44 は #43 を待っているため、まだ worker のラベルが付いていません。待っている Issue が閉じると自動で始まります",
			);
			expect(writes()).toEqual([]);
		});

		it("待っていた Issue が閉じても Worker のラベルが無い Issue", async () => {
			const { retry, context, writes, issues } = setup({ children: true });
			const blocker = issues.get(`${REPO}#43`);
			if (blocker !== undefined) {
				blocker.state = "closed";
			}
			const error = await refused(
				retry.run({ issue_number: 44, instruction: null }, context()),
			);
			expect(error.message).toBe(
				"#44 には worker のラベル（bug / implementation / prototype / security）が付いていないため、やり直せません",
			);
			expect(writes()).toEqual([]);
		});

		it("manual Issue", async () => {
			const { retry, context, writes } = setup({ children: true });
			const error = await refused(
				retry.run({ issue_number: 45, instruction: null }, context()),
			);
			expect(error.message).toBe(
				"#45 はあなたの番の manual Issue で、worker では動かせません",
			);
			expect(writes()).toEqual([]);
		});

		it("スレッドの依頼に属さない Issue", async () => {
			const { retry, context, writes, issues } = setup({ children: true });
			issues.set(`${REPO}#99`, {
				state: "open",
				closeReason: null,
				labels: ["implementation"],
			});
			const error = await refused(
				retry.run({ issue_number: 99, instruction: "直して" }, context()),
			);
			expect(error.message).toBe(
				"#99 はこのスレッドの依頼（#42）の Issue ではないため、やり直せません",
			);
			expect(writes()).toEqual([]);
		});

		it("子のある依頼の親 Issue", async () => {
			const { retry, context, writes } = setup({ children: true });
			const error = await refused(
				retry.run({ issue_number: 42, instruction: null }, context()),
			);
			expect(error.message).toMatch(/^#42 は親 Issue で/);
			expect(writes()).toEqual([]);
		});

		it("登録されていない人", async () => {
			const { retry, context, calls } = setup({ children: false });
			await refused(
				retry.run({ issue_number: 42, instruction: null }, context(mallory)),
			);
			expect(calls).toEqual([]);
		});

		it("起票した依頼の無いスレッド", async () => {
			const { retry, context, writes, run } = setup({ children: false });
			run("UPDATE requests SET status = 'cancelled'");
			const error = await refused(
				retry.run({ issue_number: 42, instruction: null }, context()),
			);
			expect(error.message).toBe("このスレッドには起票した依頼がありません");
			expect(writes()).toEqual([]);
		});
	});

	it("ラベルを外した後で付け直せなければ、手で付けるよう理由に書く", async () => {
		const { retry, context, failAddLabels, events } = setup({
			children: false,
		});
		failAddLabels.push(
			new GitHubError(
				"#42 へのラベル implementation の付与",
				"#42 へのラベル implementation の付与に失敗しました: GitHub 側でエラーが起きました（502）",
				502,
				"POST → 502",
			),
		);
		const error = await refused(
			retry.run({ issue_number: 42, instruction: null }, context()),
		);
		expect(error.message).toBe(
			"#42 からラベル implementation を外しましたが、付け直せなかったため worker は動いていません。GitHub で #42 に implementation を付けてください（#42 へのラベル implementation の付与に失敗しました: GitHub 側でエラーが起きました（502））",
		);
		expect(events).toEqual([]);
	});
});
