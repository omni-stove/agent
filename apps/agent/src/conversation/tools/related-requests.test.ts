import { describe, expect, it, vi } from "vitest";
import { fakeD1 } from "../../d1.test-helper";
import {
	ENGLISH_THREAD_INSTRUCTION,
	FOLLOW_UP_HEADING,
	parentIssueBody,
} from "../../github/parent-issue";
import { ThreadStore } from "../../questions/store";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	mallory,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type { ReferenceLedger, ReferenceReader } from "../../references/types";
import type {
	IssueRunLookup,
	RunRecord,
	RunWorkflow,
	ToolContext,
} from "../../types";
import { NOT_REGISTERED_REASON } from "../../users/access";
import { postedRejection } from "../posted-error.test-helper";
import { D1ThreadDirectory, type RequestDirectory } from "../thread-directory";
import { findRelatedRequests, RELATED_WINDOW_MS } from "./related-requests";
import { requestWords } from "./request-messages";
import {
	openRequestOperation,
	RELATED_NEXT,
	type RequestOpenInput,
} from "./request-open";

const REPO = "omni-stove/agent" as const;
const THIS_THREAD = "slack:C1:9.0";
const OTHER_THREAD = "slack:C1:1.0";
const OTHER_URL = "https://example.slack.com/archives/C1/p1000";
const NOW = Date.UTC(2026, 11, 1);
const DAY = 24 * 60 * 60 * 1000;

function insertThread(
	sqlite: ReturnType<typeof fakeD1>["sqlite"],
	threadId: string,
	issueNumber: number,
	at: number,
	repo: string = REPO,
) {
	sqlite
		.prepare(
			"INSERT INTO threads (thread_id, repo, issue_number, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
		)
		.run(threadId, repo, issueNumber, at, at);
}

function insertChild(
	sqlite: ReturnType<typeof fakeD1>["sqlite"],
	threadId: string,
	issueNumber: number,
	parent: number,
	at: number,
) {
	sqlite
		.prepare(
			"INSERT INTO issue_links (repo, issue_number, thread_id, parent_issue_number, kind, created_at) VALUES (?, ?, ?, ?, 'child', ?)",
		)
		.run(REPO, issueNumber, threadId, parent, at);
}

function run(issueNumber: number, workflow: RunWorkflow): RunRecord {
	return {
		id: issueNumber,
		repo: REPO,
		issueNumber,
		workflow,
		runId: "1",
		status: "running",
		labeledAt: 0,
		startedAt: 0,
		finishedAt: null,
		displayTitle: null,
		runAttempt: 1,
		conclusion: null,
		stalledAt: null,
	};
}

function runsOf(active: RunRecord[]): IssueRunLookup {
	return {
		async activeOn(input) {
			return active.filter((r) => r.issueNumber === input.issueNumber);
		},
	};
}

describe("D1ThreadDirectory.recentRequests", () => {
	it("ほかのスレッドの親 Issue を、threads と issue_links から新しい順に返す", async () => {
		const { db, sqlite } = fakeD1();
		insertThread(sqlite, OTHER_THREAD, 20, NOW - 2 * DAY);
		insertChild(sqlite, OTHER_THREAD, 11, 10, NOW - 5 * DAY);
		insertThread(sqlite, "slack:C1:2.0", 30, NOW - DAY);
		insertThread(sqlite, THIS_THREAD, 40, NOW);
		insertThread(sqlite, "slack:C1:3.0", 50, NOW, "omni-stove/other");
		const directory = new D1ThreadDirectory(db);
		await expect(
			directory.recentRequests({
				repo: "Omni-Stove/Agent",
				excludeThreadId: THIS_THREAD,
				since: NOW - 30 * DAY,
				limit: 10,
			}),
		).resolves.toEqual([
			{ threadId: "slack:C1:2.0", issueNumber: 30 },
			{ threadId: OTHER_THREAD, issueNumber: 20 },
			{ threadId: OTHER_THREAD, issueNumber: 10 },
		]);
	});

	it("since より前のものは返さず、limit で切る", async () => {
		const { db, sqlite } = fakeD1();
		insertThread(sqlite, "slack:C1:1.0", 10, NOW - 90 * DAY);
		insertThread(sqlite, "slack:C1:2.0", 20, NOW - 2 * DAY);
		insertThread(sqlite, "slack:C1:3.0", 30, NOW - DAY);
		const directory = new D1ThreadDirectory(db);
		await expect(
			directory.recentRequests({
				repo: REPO,
				excludeThreadId: THIS_THREAD,
				since: NOW - RELATED_WINDOW_MS,
				limit: 1,
			}),
		).resolves.toEqual([{ threadId: "slack:C1:3.0", issueNumber: 30 }]);
	});
});

describe("findRelatedRequests", () => {
	function directoryOf(issueNumbers: number[]): RequestDirectory {
		return {
			async recentRequests() {
				return issueNumbers.map((issueNumber) => ({
					threadId: OTHER_THREAD,
					issueNumber,
				}));
			},
		};
	}

	it("子 Issue の無い open な親 Issue は planning とし、planner が動いているかを添える", async () => {
		const fake = fakeGitHubOperations();
		fake.issues.set(`${REPO}#10`, {
			state: "open",
			closeReason: null,
			labels: ["planning"],
			title: "通知を減らす",
			body: `${parentIssueBody("通知が多すぎるので減らしたい", OTHER_URL)}\n<!-- planner-plan -->\n計画`,
		});
		const related = await findRelatedRequests(
			{
				directory: directoryOf([10]),
				github: fake.github,
				runs: runsOf([run(10, "planner")]),
			},
			{ repo: REPO, threadId: THIS_THREAD, now: NOW },
		);
		expect(related).toEqual([
			{
				issue: "#10",
				url: `https://github.com/${REPO}/issues/10`,
				title: "通知を減らす",
				request: "通知が多すぎるので減らしたい",
				thread_url: OTHER_URL,
				stage: "planning",
				planner_running: true,
				items: [],
			},
		]);
	});

	it("起票済みの依頼は子 Issue ごとに、未着手・実行中・PR あり・manual・完了を見分ける", async () => {
		const fake = fakeGitHubOperations();
		fake.issues.set(`${REPO}#10`, {
			state: "open",
			closeReason: null,
			labels: [],
			title: "通知を減らす",
			body: "",
		});
		const children = [
			[11, "open", ["implementation"]],
			[12, "open", ["implementation"]],
			[13, "open", ["implementation"]],
			[14, "open", ["manual"]],
			[15, "closed", ["implementation"]],
		] as const;
		for (const [number, state, labels] of children) {
			fake.issues.set(`${REPO}#${number}`, {
				state,
				closeReason: state === "closed" ? "completed" : null,
				labels: [...labels],
				title: `子 ${number}`,
			});
		}
		fake.subIssues.set(
			`${REPO}#10`,
			children.map(([number]) => ({ repo: REPO, number })),
		);
		fake.openPulls.set(`${REPO}#13`, [{ repo: REPO, number: 99 }]);
		const [related] = await findRelatedRequests(
			{
				directory: directoryOf([10]),
				github: fake.github,
				runs: runsOf([run(12, "issue-worker")]),
			},
			{ repo: REPO, threadId: THIS_THREAD, now: NOW },
		);
		expect(related?.stage).toBe("filed");
		expect(related?.thread_url).toBeNull();
		expect(
			related?.items.map((item) => [
				item.issue,
				item.stage,
				item.pull_requests,
			]),
		).toEqual([
			["#11", "not_started", []],
			["#12", "running", []],
			["#13", "pull_request_open", [`https://github.com/${REPO}/pull/99`]],
			["#14", "manual", []],
			["#15", "done", []],
		]);
	});

	it("子 Issue の無い計画は、worker のラベルが付いた親 Issue そのものを作業の Issue にする", async () => {
		const fake = fakeGitHubOperations();
		fake.issues.set(`${REPO}#10`, {
			state: "open",
			closeReason: null,
			labels: ["bug"],
			title: "ログインが落ちる",
		});
		const [related] = await findRelatedRequests(
			{ directory: directoryOf([10]), github: fake.github, runs: runsOf([]) },
			{ repo: REPO, threadId: THIS_THREAD, now: NOW },
		);
		expect(related?.stage).toBe("filed");
		expect(related?.items).toEqual([
			{
				issue: "#10",
				url: `https://github.com/${REPO}/issues/10`,
				title: "ログインが落ちる",
				stage: "not_started",
				pull_requests: [],
			},
		]);
	});

	it("閉じた親 Issue は、完了なら done、それ以外は dropped にし、子 Issue は読まない", async () => {
		const fake = fakeGitHubOperations();
		fake.issues.set(`${REPO}#10`, {
			state: "closed",
			closeReason: "completed",
			labels: [],
		});
		fake.issues.set(`${REPO}#20`, {
			state: "closed",
			closeReason: "not_planned",
			labels: [],
		});
		const related = await findRelatedRequests(
			{
				directory: directoryOf([10, 20]),
				github: fake.github,
				runs: runsOf([]),
			},
			{ repo: REPO, threadId: THIS_THREAD, now: NOW },
		);
		expect(related.map((r) => [r.issue, r.stage])).toEqual([
			["#10", "done"],
			["#20", "dropped"],
		]);
		expect(fake.calls.map((call) => call.method)).toEqual([
			"getIssue",
			"getIssue",
		]);
	});

	it("読めない親 Issue は飛ばす", async () => {
		const fake = fakeGitHubOperations();
		fake.issues.set(`${REPO}#20`, {
			state: "closed",
			closeReason: "completed",
			labels: [],
		});
		const related = await findRelatedRequests(
			{
				directory: directoryOf([10, 20]),
				github: fake.github,
				runs: runsOf([]),
			},
			{ repo: REPO, threadId: THIS_THREAD, now: NOW },
		);
		expect(related.map((r) => r.issue)).toEqual(["#20"]);
	});
});

describe("request の open と似た依頼", () => {
	function setup(options: {
		related: number[];
		failLookup?: boolean;
		prepare?: (fake: ReturnType<typeof fakeGitHubOperations>) => void;
	}) {
		const fake = fakeGitHubOperations();
		for (const number of options.related) {
			fake.issues.set(`${REPO}#${number}`, {
				state: "open",
				closeReason: null,
				labels: ["planning"],
				title: `依頼 ${number}`,
			});
		}
		options.prepare?.(fake);
		const store = new ThreadStore(threadDatabase(), undefined, () => "ja");
		const unused = async (): Promise<never> => {
			throw new Error("not used in these tests");
		};
		const reader: ReferenceReader = { read: unused };
		const ledger: ReferenceLedger = {
			add: unused,
			list: unused,
			remove: unused,
		};
		const deps = {
			store,
			github: fake.github,
			users: fakeUsers(),
			directory: { async link() {} },
			reader,
			ledger,
			files: { download: unused },
			repo: REPO,
			unbound: null,
			threadId: THIS_THREAD,
			threadUrl: "https://example.slack.com/archives/C1/p9000",
			requests: {
				async recentRequests() {
					if (options.failLookup === true) {
						throw new Error("D1 is down");
					}
					return options.related.map((issueNumber) => ({
						threadId: OTHER_THREAD,
						issueNumber,
					}));
				},
			},
			runs: runsOf([]),
			now: () => NOW,
		};
		const tool = {
			run: (input: RequestOpenInput, at: ToolContext) =>
				openRequestOperation(deps, input, at),
		};
		const context: ToolContext = {
			timeZone: "Asia/Tokyo",
			env: {} as ToolContext["env"],
			threadId: THIS_THREAD,
			user: alice,
			files: [],
			locale: "ja",
		};
		const created = () =>
			fake.calls.filter((call) => call.method === "createIssue");
		return { tool, context, store, created };
	}

	it("ほかのスレッドに最近の依頼があれば起票せず、related として返す", async () => {
		const { tool, context, store, created } = setup({ related: [10] });
		const output = await tool.run(
			{
				request: "通知を減らしたい",
				title: "通知を減らす",
				delegate_all: false,
			},
			context,
		);
		expect(output).toMatchObject({
			filed: false,
			related: [{ issue: "#10", stage: "planning" }],
			next: RELATED_NEXT,
		});
		expect(created()).toEqual([]);
		expect(store.latestRequest()).toBeNull();
	});

	it("このスレッドの依頼が計画中なら、ほかのスレッドの依頼を探す前に断る", async () => {
		const { tool, context, store, created } = setup({ related: [10] });
		store.openRequest({ repo: REPO, delegateAll: false, requestedBy: alice });
		await expect(
			postedRejection(
				tool.run(
					{
						request: "通知を減らしたい",
						title: "通知を減らす",
						delegate_all: false,
					},
					context,
				),
			),
		).resolves.toMatch(/^このスレッドの依頼はまだ計画中か回答待ちです/);
		expect(created()).toEqual([]);
	});

	it("確かめた後に別の依頼が開かれていたら、計画中の理由をそのまま投稿する", async () => {
		const { tool, context, store, created } = setup({ related: [] });
		store.openRequest({ repo: REPO, delegateAll: false, requestedBy: alice });
		store.latestRequest = () => null;
		const input = {
			request: "通知を減らしたい",
			title: "通知を減らす",
			delegate_all: false,
			related_checked: true,
		};
		await expect(postedRejection(tool.run(input, context))).resolves.toBe(
			requestWords("ja").unfinishedRequest,
		);
		expect(created()).toEqual([]);
	});

	it("未登録のユーザーは、理由をそのまま投稿して断る", async () => {
		const { tool, context, store, created } = setup({ related: [] });
		await expect(
			postedRejection(
				tool.run(
					{
						request: "通知を減らしたい",
						title: "通知を減らす",
						delegate_all: false,
					},
					{ ...context, user: mallory },
				),
			),
		).resolves.toBe(NOT_REGISTERED_REASON);
		expect(created()).toEqual([]);
		expect(store.latestRequest()).toBeNull();
	});

	it("related_checked なら探さずに起票し、related_issue_urls を本文に書く", async () => {
		const { tool, context, created } = setup({ related: [10] });
		const url = `https://github.com/${REPO}/issues/10`;
		const output = await tool.run(
			{
				request: "通知を減らしたい",
				title: "通知を減らす",
				delegate_all: false,
				related_checked: true,
				related_issue_urls: [url, url],
			},
			context,
		);
		expect(output).toMatchObject({ filed: true, warning: null });
		expect(created()[0]?.input).toMatchObject({
			body: parentIssueBody(
				"通知を減らしたい",
				"https://example.slack.com/archives/C1/p9000",
				[url],
			),
		});
	});

	it("ほかの repo の Issue は related_issue_urls に渡せず、理由はモデルに返す", async () => {
		const { tool, context, created } = setup({ related: [] });
		const run = tool.run(
			{
				request: "通知を減らしたい",
				title: "通知を減らす",
				delegate_all: false,
				related_issue_urls: ["https://github.com/omni-stove/other/issues/1"],
			},
			context,
		);
		await expect(run).rejects.toThrow(
			"omni-stove/agent の Issue の URL だけです",
		);
		await expect(postedRejection(run)).resolves.toBeNull();
		expect(created()).toEqual([]);
	});

	it("似た依頼を探せなくても起票し、warning で知らせる", async () => {
		const { tool, context, created } = setup({ related: [], failLookup: true });
		const output = await tool.run(
			{
				request: "通知を減らしたい",
				title: "通知を減らす",
				delegate_all: false,
			},
			context,
		);
		expect(output).toMatchObject({
			filed: true,
			warning: "ほかのスレッドの依頼と重なっていないかを確かめられませんでした",
		});
		expect(created()).toHaveLength(1);
	});

	describe("follow_up", () => {
		const url = `https://github.com/${REPO}/issues/10`;
		const THREAD_URL = "https://example.slack.com/archives/C1/p9000";

		/** #10 is open with child #11 in `childState`, as a request whose plan was filed. */
		function filedWithChild(childState: "open" | "closed") {
			return (fake: ReturnType<typeof fakeGitHubOperations>) => {
				fake.issues.set(`${REPO}#10`, {
					state: "open",
					closeReason: null,
					labels: [],
					title: "参考出来高",
				});
				fake.issues.set(`${REPO}#11`, {
					state: childState,
					closeReason: childState === "closed" ? "completed" : null,
					labels: ["implementation"],
					title: "子 11",
				});
				fake.subIssues.set(`${REPO}#10`, [{ repo: REPO, number: 11 }]);
			};
		}

		it("続きにする依頼の作業が終わっていれば、planner を通さず implementation を付けて起票済みにする", async () => {
			const { tool, context, store, created } = setup({
				related: [],
				prepare: filedWithChild("closed"),
			});
			const output = await tool.run(
				{
					request: "通知を減らしたい",
					title: "出来高の乖離を知らせる",
					delegate_all: false,
					related_checked: true,
					related_issue_urls: [url],
					follow_up: true,
				},
				context,
			);
			expect(output).toMatchObject({
				filed: true,
				reply: expect.stringContaining("planner を通さず worker に渡しました"),
			});
			expect(created()[0]?.input).toMatchObject({
				labels: ["implementation"],
				body: parentIssueBody(
					"通知を減らしたい",
					THREAD_URL,
					[url],
					FOLLOW_UP_HEADING,
				),
			});
			expect(store.latestRequest()?.status).toBe("filed");
		});

		it("続きにする依頼に終わっていない作業があれば断り、何も起票せず、理由をそのまま投稿する", async () => {
			const { tool, context, store, created } = setup({
				related: [],
				prepare: filedWithChild("open"),
			});
			await expect(
				postedRejection(
					tool.run(
						{
							request: "通知を減らしたい",
							title: "出来高の乖離を知らせる",
							delegate_all: false,
							related_checked: true,
							related_issue_urls: [url],
							follow_up: true,
						},
						context,
					),
				),
			).resolves.toBe(requestWords("ja").followedUnsettled(url));
			expect(created()).toEqual([]);
			expect(store.latestRequest()).toBeNull();
		});

		it("続きにする依頼の状態を読めなければ断り、何も起票せず、理由をそのまま投稿する", async () => {
			const logged = vi.spyOn(console, "error").mockImplementation(() => {});
			const { tool, context, store, created } = setup({ related: [] });
			await expect(
				postedRejection(
					tool.run(
						{
							request: "通知を減らしたい",
							title: "出来高の乖離を知らせる",
							delegate_all: false,
							related_checked: true,
							related_issue_urls: [url],
							follow_up: true,
						},
						context,
					),
				),
			).resolves.toBe(requestWords("ja").followedUnreadable(url));
			expect(created()).toEqual([]);
			expect(store.latestRequest()).toBeNull();
			expect(logged).toHaveBeenCalled();
			logged.mockRestore();
		});

		it("続きにする依頼が無いか、資料があれば断り、理由はモデルに返す", async () => {
			const { tool, context, created } = setup({
				related: [],
				prepare: filedWithChild("closed"),
			});
			const noRelated = tool.run(
				{
					request: "通知を減らしたい",
					title: "出来高の乖離を知らせる",
					delegate_all: false,
					related_checked: true,
					follow_up: true,
				},
				context,
			);
			await expect(noRelated).rejects.toThrow("既存の依頼の続きだけです");
			await expect(postedRejection(noRelated)).resolves.toBeNull();
			const withMaterials = tool.run(
				{
					request: "通知を減らしたい",
					title: "出来高の乖離を知らせる",
					delegate_all: false,
					related_checked: true,
					related_issue_urls: [url],
					reference_urls: ["https://example.notion.site/page"],
					follow_up: true,
				},
				context,
			);
			await expect(withMaterials).rejects.toThrow(
				"資料つきの依頼は planner を通します",
			);
			await expect(postedRejection(withMaterials)).resolves.toBeNull();
			expect(created()).toEqual([]);
		});

		it("英語のスレッドでは、英語で書くよう求める一文を本文に足し、返事も英語で書く", async () => {
			const { tool, context, created } = setup({
				related: [],
				prepare: filedWithChild("closed"),
			});
			const output = await tool.run(
				{
					request: "通知を減らしたい",
					title: "Warn about volume gaps",
					delegate_all: false,
					related_checked: true,
					related_issue_urls: [url],
					follow_up: true,
				},
				{ ...context, locale: "en" },
			);
			expect(output).toMatchObject({
				filed: true,
				reply: expect.stringMatching(
					/^Handed it to the worker without the planner: /,
				),
			});
			expect(created()[0]?.input).toMatchObject({
				body: `${parentIssueBody("通知を減らしたい", THREAD_URL, [url], FOLLOW_UP_HEADING)}\n${ENGLISH_THREAD_INSTRUCTION}\n`,
			});
		});

		it("英語のスレッドでは断る理由を英語で書く", async () => {
			const { tool, context } = setup({
				related: [],
				prepare: filedWithChild("open"),
			});
			const english = { ...context, locale: "en" as const };
			await expect(
				tool.run(
					{
						request: "通知を減らしたい",
						title: "Warn about volume gaps",
						delegate_all: false,
						related_checked: true,
						related_issue_urls: [url],
						follow_up: true,
					},
					english,
				),
			).rejects.toThrow(
				`The request ${url} still has work that is not finished. Only a follow-up of a request whose work is finished can skip the planner`,
			);
			await expect(
				tool.run(
					{
						request: "通知を減らしたい",
						title: "Warn about volume gaps",
						delegate_all: false,
						related_checked: true,
						follow_up: true,
					},
					english,
				),
			).rejects.toThrow(
				"Only a follow-up of an existing request can skip the planner. Name the requests it follows in related_issue_urls",
			);
		});
	});

	it("英語のスレッドで似た依頼を探せなければ、warning を英語で書く", async () => {
		const { tool, context } = setup({ related: [], failLookup: true });
		const output = await tool.run(
			{
				request: "通知を減らしたい",
				title: "Fewer notices",
				delegate_all: false,
			},
			{ ...context, locale: "en" },
		);
		expect(output).toMatchObject({
			filed: true,
			warning:
				"Could not check whether this overlaps requests in other threads",
		});
	});
});
