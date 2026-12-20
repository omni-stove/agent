import { describe, expect, it } from "vitest";
import { GitHubError } from "../../github/errors";
import type { Locale } from "../../i18n/locale";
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
import type { ListedReference, ReferenceLedger } from "../../references/types";
import type {
	GitHubOperations,
	IssueRunLookup,
	RunRecord,
	ToolContext,
} from "../../types";
import { NOT_REGISTERED_REASON } from "../../users/access";
import { ToolError } from "../errors";
import { postedReason } from "../posted-error.test-helper";
import { RETRY_HEADING, retry } from "../request-actions/retry";
import { readTreeTool } from "./read-tree";
import { requestWords } from "./request-messages";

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
/** A ledger whose only parent issue, #42, has `materials`; it records nothing. */
function fakeLedger(
	materials: Pick<ListedReference, "title" | "url">[] = [],
): ReferenceLedger {
	return {
		list: async (issue: { issueNumber: number }) =>
			(issue.issueNumber === 42 ? materials : []) as ListedReference[],
	} as unknown as ReferenceLedger;
}

function setup(options: {
	children: boolean;
	materials?: Pick<ListedReference, "title" | "url">[];
}) {
	const run = threadDatabase();
	const store = new ThreadStore(run, undefined, () => "ja");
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
		ledger: fakeLedger(options.materials),
	};
	const context = (user = alice, locale: Locale = "ja") =>
		({
			threadId: "slack:C1:1.0",
			user,
			locale,
			timeZone: "Asia/Tokyo",
		}) as unknown as ToolContext;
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
		/**
		 * The worker run again by `change_request` (`retry` of the request actions) as alice asks, with the line
		 * the tool posts as `reply`.
		 */
		retry: async (
			issueNumber: number,
			instruction: string | null,
			locale: Locale = "ja",
		) => {
			const result = await retry(deps, {
				issueNumber,
				instruction,
				login: "alice-gh",
				threadId: "slack:C1:1.0",
				locale,
			});
			return {
				...result,
				reply: requestWords(locale).retrying(
					result.name,
					result.label,
					result.issueUrl,
					result.instructed,
				),
			};
		},
		context,
		writes,
	};
}

/** Awaits a refused call and returns its error, whose reason is to be posted to the thread as is. */
async function refused(promise: Promise<unknown>): Promise<ToolError> {
	const error = await promise.then(
		() => {
			throw new Error("expected the tool to refuse");
		},
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ToolError);
	expect(postedReason(error)).toBe((error as ToolError).message);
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

	it("親 Issue の判断材料を materials に返す", async () => {
		const { readTree, context } = setup({
			children: false,
			materials: [{ title: "仕様", url: "https://a.example/1" }],
		});
		const output = await readTree.run({}, context());
		expect(output.materials).toEqual([
			{ title: "仕様", url: "https://a.example/1" },
		]);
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
			store: new ThreadStore(run, undefined, () => "ja"),
			github: fake.github,
			users: fakeUsers(),
			runs: { activeOn: async () => [] },
			ledger: fakeLedger(),
		});
		const error = await refused(
			tool.run({}, {
				user: alice,
				locale: "ja",
				timeZone: "Asia/Tokyo",
			} as unknown as ToolContext),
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

	it("英語のスレッドでは一覧を英語で書く", async () => {
		const { readTree, context, issues } = setup({ children: true });
		const titles: [number, string][] = [
			[43, "Build the settings page"],
			[44, "Send the notices"],
			[45, "Check it in production"],
			[46, "Delete old notices"],
		];
		for (const [number, title] of titles) {
			const issue = issues.get(`${REPO}#${number}`);
			if (issue !== undefined) {
				issue.title = title;
			}
		}
		const output = await readTree.run({}, context(alice, "en"));
		expect(output.reply).toBe(
			[
				"Request omni-stove/agent#42 (filed)",
				"- parent #42: open",
				"- #43 Build the settings page: open / label implementation / issue-worker running (https://github.com/omni-stove/agent/actions/runs/900)",
				"- #44 Send the notices: open / waiting for #43",
				"- #46 Delete old notices: closed (completed) / label bug",
				"",
				"Your turn:",
				"- #45 Check it in production: open / label manual / waiting for #43, #44",
			].join("\n"),
		);
	});

	it("英語のスレッドでは起動待ちと「あなたの番: なし」も英語で書く", async () => {
		const empty = setup({ children: true });
		empty.subIssues.set(`${REPO}#42`, [{ repo: REPO, number: 43 }]);
		const output = await empty.readTree.run({}, empty.context(alice, "en"));
		expect(output.reply.split("\n").slice(-2)).toEqual(["", "Your turn: none"]);

		const single = setup({ children: false });
		single.active.push(runOn(42, "expected"));
		expect(
			(await single.readTree.run({}, single.context(alice, "en"))).reply,
		).toBe(
			[
				"Request omni-stove/agent#42 (filed)",
				"- parent #42: open / label implementation / issue-worker waiting to start",
			].join("\n"),
		);
	});
});

describe("change_request の worker のやり直し", () => {
	it("指示があれば Issue と開いている PR にコメントしてから、ラベルを外して付け直す", async () => {
		const { retry, writes, active, openPulls, events } = setup({
			children: true,
		});
		active.length = 0;
		openPulls.set(`${REPO}#43`, [{ repo: REPO, number: 50 }]);
		const output = await retry(43, "  権限を直したので、もう一度読み直して  ");
		const body = [
			RETRY_HEADING,
			"",
			"次の指示を前提に続けてください。",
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
			name: "#43",
			issueUrl: "https://github.com/omni-stove/agent/issues/43",
			label: "implementation",
			commentUrls: [
				"https://github.com/omni-stove/agent/issues/43#issuecomment-1",
				"https://github.com/omni-stove/agent/issues/50#issuecomment-1",
			],
			instructed: true,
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
		const { retry, writes, metrics } = setup({ children: false });
		metrics.failing = true;
		const output = await retry(42, null);
		expect(output.label).toBe("implementation");
		expect(writes().map((call) => call.method)).toEqual([
			"removeLabel",
			"addLabels",
		]);
	});

	it("子の無い依頼は親 Issue のラベルを付け直し、指示が無ければコメントしない", async () => {
		const { retry, writes, calls } = setup({ children: false });
		const output = await retry(42, null);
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
		expect(output.commentUrls).toEqual([]);
	});

	describe("断って GitHub に何も書かない", () => {
		it("実行中の run がある Issue", async () => {
			const { retry, writes } = setup({ children: true });
			const error = await refused(retry(43, "直して"));
			expect(error.message).toBe(
				"#43 では issue-worker が実行中です（https://github.com/omni-stove/agent/actions/runs/900）。終わってからやり直してください",
			);
			expect(writes()).toEqual([]);
		});

		it("起動を待っている run がある Issue", async () => {
			const { retry, writes, active } = setup({ children: false });
			active.push(runOn(42, "expected"));
			const error = await refused(retry(42, null));
			expect(error.message).toMatch(
				/^#42 は issue-worker の起動を待っています/,
			);
			expect(writes()).toEqual([]);
		});

		it("閉じている Issue", async () => {
			const { retry, writes } = setup({ children: true });
			const error = await refused(retry(46, "直して"));
			expect(error.message).toMatch(/^#46 は閉じているため、やり直せません/);
			expect(writes()).toEqual([]);
		});

		it("blocked by を待っていて Worker のラベルが無い Issue", async () => {
			const { retry, writes } = setup({ children: true });
			const error = await refused(retry(44, "直して"));
			expect(error.message).toBe(
				"#44 は #43 を待っているため、まだ worker のラベルが付いていません。待っている Issue が閉じると自動で始まります",
			);
			expect(writes()).toEqual([]);
		});

		it("待っていた Issue が閉じても Worker のラベルが無い Issue", async () => {
			const { retry, writes, issues } = setup({ children: true });
			const blocker = issues.get(`${REPO}#43`);
			if (blocker !== undefined) {
				blocker.state = "closed";
			}
			const error = await refused(retry(44, null));
			expect(error.message).toBe(
				"#44 には worker のラベル（bug / implementation / prototype / security）が付いていないため、やり直せません",
			);
			expect(writes()).toEqual([]);
		});

		it("manual Issue", async () => {
			const { retry, writes } = setup({ children: true });
			const error = await refused(retry(45, null));
			expect(error.message).toBe(
				"#45 はあなたの番の manual Issue で、worker では動かせません",
			);
			expect(writes()).toEqual([]);
		});

		it("スレッドの依頼に属さない Issue", async () => {
			const { retry, writes, issues } = setup({ children: true });
			issues.set(`${REPO}#99`, {
				state: "open",
				closeReason: null,
				labels: ["implementation"],
			});
			const error = await refused(retry(99, "直して"));
			expect(error.message).toBe(
				"#99 はこのスレッドの依頼（#42）の Issue ではないため、やり直せません",
			);
			expect(writes()).toEqual([]);
		});

		it("子のある依頼の親 Issue", async () => {
			const { retry, writes } = setup({ children: true });
			const error = await refused(retry(42, null));
			expect(error.message).toMatch(/^#42 は親 Issue で/);
			expect(writes()).toEqual([]);
		});

		it("起票した依頼の無いスレッド", async () => {
			const { retry, writes, run } = setup({ children: false });
			run("UPDATE requests SET status = 'cancelled'");
			const error = await refused(retry(42, null));
			expect(error.message).toBe("このスレッドには起票した依頼がありません");
			expect(writes()).toEqual([]);
		});
	});

	describe("英語のスレッド", () => {
		it("返事を英語で書き、GitHub に書く指示のコメントは日本語のまま", async () => {
			const { retry, writes, active } = setup({ children: true });
			active.length = 0;
			const output = await retry(43, "Read the settings again", "en");
			expect(output.reply).toBe(
				"Running the worker on #43 again with the instruction (implementation): https://github.com/omni-stove/agent/issues/43",
			);
			expect(writes()[0]?.input).toMatchObject({
				body: expect.stringContaining("次の指示を前提に続けてください。"),
			});
		});

		it.each([
			[
				43,
				"issue-worker is running on #43 (https://github.com/omni-stove/agent/actions/runs/900). Retry once it finishes",
			],
			[
				46,
				"#46 is closed, so it cannot be retried. To retry it, reopen the issue on GitHub first, then ask",
			],
			[
				44,
				"#44 is waiting for #43, so it has no worker label yet. It starts on its own once those close",
			],
			[
				45,
				"#45 is a manual issue for you to do, which the worker cannot run on",
			],
			[
				42,
				"#42 is the parent issue, and the worker runs on its child issues. Say which child issue to retry",
			],
			[
				99,
				"#99 is not an issue of this thread's request (#42), so it cannot be retried",
			],
		])("#%i は英語の理由で断る", async (issueNumber, reason) => {
			const { retry, writes } = setup({ children: true });
			const error = await refused(retry(issueNumber, null, "en"));
			expect(error.message).toBe(reason);
			expect(writes()).toEqual([]);
		});

		it("ラベルを付け直せなければ、手で付けるよう英語で書く", async () => {
			const { retry, failAddLabels } = setup({ children: false });
			failAddLabels.push(
				new GitHubError(
					"add the label implementation to #42",
					"Failed to add the label implementation to #42: GitHub had an error on its side (502). Try again later",
					502,
					"POST → 502",
				),
			);
			const error = await refused(retry(42, null, "en"));
			expect(error.message).toBe(
				"Removed the label implementation from #42 but could not put it back, so the worker is not running. Add implementation to #42 on GitHub (Failed to add the label implementation to #42: GitHub had an error on its side (502). Try again later)",
			);
		});
	});

	it("ラベルを外した後で付け直せなければ、手で付けるよう理由に書く", async () => {
		const { retry, failAddLabels, events } = setup({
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
		const error = await refused(retry(42, null));
		expect(error.message).toBe(
			"#42 からラベル implementation を外しましたが、付け直せなかったため worker は動いていません。GitHub で #42 に implementation を付けてください（#42 へのラベル implementation の付与に失敗しました: GitHub 側でエラーが起きました（502））",
		);
		expect(events).toEqual([]);
	});
});
