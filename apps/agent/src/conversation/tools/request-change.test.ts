import { describe, expect, it } from "vitest";
import {
	pullFixRequest,
	REFIX_OPTION,
	refixRequest,
} from "../../decisions/github-asks";
import { decisionWords } from "../../decisions/messages";
import { fakeMetrics } from "../../metrics/fake-metrics.test-helper";
import { pullsWords } from "../../pulls/messages";
import { ThreadStore } from "../../questions/store";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	insertRequest,
	mallory,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type { ReferenceLedger } from "../../references/types";
import { ToolRegistry } from "../../tools";
import type {
	DecisionAnswer,
	DecisionRecord,
	IssueThreadLink,
	OpenPullRequest,
	RepoName,
	RequestStatus,
	RunRecord,
	ToolContext,
} from "../../types";
import { ToolError } from "../errors";
import { postedReason } from "../posted-error.test-helper";
import {
	changeRequestWords,
	REPLAN_WITHOUT_INSTRUCTION,
} from "./change-request-messages";
import { requestTool } from "./request";
import type { RequestChangeDeps, RequestChangeInput } from "./request-change";
import { requestWords } from "./request-messages";
import { OPEN_DEPS } from "./request-open.test-helper";

const repo: RepoName = "omni-stove/agent";
const threadId = "slack:C1:1.0";
const words = requestWords("ja");

function openPull(number: number): OpenPullRequest {
	return {
		repo,
		number,
		title: `PR ${number}`,
		url: `https://github.com/${repo}/pull/${number}`,
		author: "someone",
		assignees: [],
		reviewers: [],
		draft: false,
		crossRepository: false,
		mergeable: "mergeable",
		reviewDecision: "review_required",
		checks: "success",
		headSha: "0123abc",
		headCommittedAt: 0,
		stalled: null,
		fixRequested: false,
		updatedAt: 0,
	};
}

function stuckDecision(): DecisionRecord {
	return {
		id: 7,
		requestId: 1,
		repo,
		issueNumber: 50,
		prNumber: 60,
		runId: "1",
		origin: "stuck-pr",
		reason: "CI Gate が直せず止まった",
		options: [
			{ id: REFIX_OPTION, label: "修正をやり直す", description: "" },
			{ id: "take_over", label: "手元で引き取る", description: "" },
		],
		recommended: null,
		resumeLabel: "implementation",
		askedAt: 0,
		cardMessageId: "m1",
		remindersSent: 0,
		resume: "pending",
		commentUrl: null,
		answer: null,
	};
}

/** The stuck PR's decision as answered already, with 「手元で引き取る」. */
function decidedDecision(): DecisionRecord {
	return {
		...stuckDecision(),
		answer: {
			optionId: "take_over",
			text: null,
			decidedBy: alice,
			delegated: false,
			decidedAt: 0,
		},
	};
}

/**
 * `request` over a thread whose request (in `status`) has parent #42; the filed request has child #50 with
 * `labels`, closed by PR #60 when `pullOpen`. `tool.run` calls it with `operation: change`; `held` builds it as for
 * a thread with no request, with every other operation held back.
 */
function setup(
	input: {
		status?: RequestStatus;
		labels?: string[];
		pullOpen?: boolean;
		stuck?: boolean;
		active?: RunRecord[];
		/** What answering the stuck PR's decision comes to, when it is not recorded. */
		answered?: "unregistered" | "closed";
		held?: boolean;
	} = {},
) {
	const run = threadDatabase();
	const store = new ThreadStore(
		run,
		() => 1000,
		() => "ja",
	);
	insertRequest(run, input.status ?? "filed");
	const fake = fakeGitHubOperations();
	fake.issues.set(`${repo}#42`, {
		state: "open",
		closeReason: null,
		labels: [],
	});
	fake.issues.set(`${repo}#50`, {
		state: "open",
		closeReason: null,
		labels: input.labels ?? ["implementation"],
		body: "やること",
	});
	fake.subIssues.set(`${repo}#42`, [{ repo, number: 50 }]);
	if (input.pullOpen === true) {
		fake.repoPulls.set(repo, [openPull(60)]);
		fake.pulls.set(`${repo}#60`, [{ repo, number: 50 }]);
		fake.openPulls.set(`${repo}#50`, [{ repo, number: 60 }]);
	}
	const links = new Map<string, IssueThreadLink>([
		[
			`${repo}#42`,
			{
				repo,
				issueNumber: 42,
				threadId,
				parentIssueNumber: 42,
				kind: "parent",
			},
		],
		[
			`${repo}#50`,
			{ repo, issueNumber: 50, threadId, parentIssueNumber: 42, kind: "child" },
		],
	]);
	const answers: { decisionId: number; answer: DecisionAnswer }[] = [];
	const open = input.stuck === true ? [stuckDecision()] : [];
	const metrics = fakeMetrics();
	const deps: RequestChangeDeps = {
		store,
		github: fake.github,
		users: fakeUsers(),
		links: {
			async find(query) {
				return links.get(`${query.repo}#${query.issueNumber}`) ?? null;
			},
			async unlink() {},
		},
		runs: { activeOn: async () => input.active ?? [] },
		events: metrics.eventLog,
		decisions: {
			open: () => open,
			async answer(request) {
				answers.push({
					decisionId: request.decisionId,
					answer: request.answer,
				});
				const decision = stuckDecision();
				if (input.answered === "unregistered") {
					return { kind: "unregistered" };
				}
				if (input.answered === "closed") {
					return { kind: "closed", decision: decidedDecision() };
				}
				return {
					kind: "resumed",
					decision: {
						...decision,
						answer: {
							optionId:
								request.answer.kind === "option"
									? request.answer.optionId
									: null,
							text: request.answer.kind === "text" ? request.answer.text : null,
							decidedBy: request.user,
							delegated: false,
							decidedAt: 0,
						},
					},
					commentUrl: `https://github.com/${repo}/pull/60#issuecomment-1`,
				};
			},
		},
		repo,
	};
	const request = requestTool({
		...deps,
		...OPEN_DEPS,
		schedule: async () => {},
		ledger: { list: async () => [] } as unknown as ReferenceLedger,
		blocked:
			input.held === true ? "このスレッドにはまだ依頼がありません" : null,
		unfiled: input.held === true ? "起票した依頼がありません" : null,
		questions: null,
		unasked:
			input.held === true
				? "このスレッドには答えを待っている質問も判断もありません"
				: null,
	});
	const tool = {
		run: (change: RequestChangeInput, at: ToolContext) =>
			request.run({ operation: "change", ...change }, at),
	};
	const context = (user = alice) =>
		({
			threadId,
			user,
			locale: "ja",
			timeZone: "Asia/Tokyo",
		}) as unknown as ToolContext;
	const writes = () =>
		fake.calls.filter((call) =>
			[
				"commentOnIssue",
				"removeLabel",
				"addLabels",
				"updateIssueBody",
				"requestFix",
			].includes(call.method),
		);
	return {
		...fake,
		run,
		links,
		request,
		tool,
		context,
		writes,
		answers,
		events: metrics.events,
	};
}

/** Awaits a refused call and returns its reason as posted to the thread as is; `null` if it goes to the model. */
async function refusal(promise: Promise<unknown>): Promise<string | null> {
	const error = await promise.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(ToolError);
	return postedReason(error);
}

describe("request: change", () => {
	it("request の operation に change を出し、対象と指示を入力に持つ", () => {
		const { request } = setup();
		const [definition] = new ToolRegistry().register(request).definitions();
		const schema = definition?.input_schema as {
			properties: Record<string, { type?: unknown; enum?: string[] }>;
		};
		expect(definition?.name).toBe("request");
		expect(schema.properties.operation?.enum).toContain("change");
		expect(schema.properties.target?.type).toEqual(["string", "null"]);
		expect(schema.properties.instruction?.type).toEqual(["string", "null"]);
		expect(definition?.description).toMatch(/ask_target/);
	});

	it("ほかの操作を出せないスレッドでも open と change だけを出し、止めずに動かす", async () => {
		const { request, tool, context, writes } = setup({
			pullOpen: true,
			held: true,
		});
		const schema = request.inputSchema as {
			properties: Record<string, { enum?: string[] }>;
		};
		expect(schema.properties.operation?.enum).toEqual(["open", "change"]);
		const output = await tool.run({ target: "#60" }, context());
		expect(output).toMatchObject({ status: "done", action: "fix_pull" });
		expect(writes().map((call) => call.method)).toEqual(["requestFix"]);
	});

	it("登録されていない人は断り、GitHub を読まず、理由をそのまま投稿する", async () => {
		const { tool, context, calls } = setup();
		expect(
			await refusal(
				tool.run({ target: "#50", instruction: "直す" }, context(mallory)),
			),
		).toMatch(/GitHub との連携が要ります/);
		expect(calls).toEqual([]);
	});

	it("登録されていない人の stuck-pr の判断への回答は、理由をそのまま投稿する", async () => {
		const { tool, context } = setup({
			pullOpen: true,
			stuck: true,
			answered: "unregistered",
		});
		expect(
			await refusal(tool.run({ target: "#60", instruction: null }, context())),
		).toBe(decisionWords("ja").unregisteredAnswerer);
	});

	it("もう答えられた stuck-pr の判断は、その答えをそのまま投稿して断る", async () => {
		const { tool, context } = setup({
			pullOpen: true,
			stuck: true,
			answered: "closed",
		});
		expect(
			await refusal(tool.run({ target: "#60", instruction: null }, context())),
		).toBe(decisionWords("ja").alreadyDecidedAs("手元で引き取る"));
	});

	it("読めない対象は、理由をモデルに返す", async () => {
		const { tool, context } = setup();
		expect(
			await refusal(
				tool.run({ target: "ログイン画面", instruction: "直す" }, context()),
			),
		).toBeNull();
	});

	it("開いている PR がある子 Issue は、ラベルを付け直さず PR の修正を頼む", async () => {
		const { tool, context, writes } = setup({ pullOpen: true });
		const output = await tool.run(
			{ target: "#50", instruction: "保存ボタンを右寄せにする" },
			context(),
		);
		expect(output).toEqual({
			status: "done",
			action: "fix_pull",
			reply: pullsWords("ja").fixStarted(
				"PR #60",
				`https://github.com/${repo}/pull/60`,
			),
			url: `https://github.com/${repo}/pull/60`,
		});
		expect(writes()).toEqual([
			{
				method: "requestFix",
				input: {
					repo,
					pull: 60,
					request: pullFixRequest("保存ボタンを右寄せにする", "alice-gh"),
				},
			},
		]);
	});

	it("指示の無い PR 修正は、コンフリクト・CI・レビュー指摘を直すよう頼む", async () => {
		const { tool, context, writes } = setup({ pullOpen: true });
		await tool.run({ target: "#60", instruction: null }, context());
		expect(writes()).toEqual([
			{
				method: "requestFix",
				input: {
					repo,
					pull: 60,
					request: pullFixRequest(refixRequest(null), "alice-gh"),
				},
			},
		]);
	});

	it("stuck-pr の判断がある PR は、自由記述の回答として記録し、自分では GitHub に書かない", async () => {
		const { tool, context, writes, answers } = setup({
			pullOpen: true,
			stuck: true,
		});
		const output = await tool.run(
			{ target: "#60", instruction: "テストのタイムアウトを延ばす" },
			context(),
		);
		expect(answers).toEqual([
			{
				decisionId: 7,
				answer: { kind: "text", text: "テストのタイムアウトを延ばす" },
			},
		]);
		expect(output).toEqual({
			status: "done",
			action: "answer_decision",
			reply: decisionWords("ja").recordedAndDone(
				"テストのタイムアウトを延ばす",
				"refix",
			),
			url: `https://github.com/${repo}/pull/60`,
		});
		expect(writes()).toEqual([]);
	});

	it("指示の無い stuck-pr の判断は「修正をやり直す」を選ぶ", async () => {
		const { tool, context, answers } = setup({ pullOpen: true, stuck: true });
		await tool.run({ target: "#60", instruction: null }, context());
		expect(answers).toEqual([
			{ decisionId: 7, answer: { kind: "option", optionId: REFIX_OPTION } },
		]);
	});

	it("worker のラベルがあって PR の無い子 Issue は、指示つきで worker をやり直す", async () => {
		const { tool, context, writes, events } = setup();
		const output = await tool.run(
			{ target: "#50", instruction: "テストも足す" },
			context(),
		);
		expect(output).toMatchObject({ status: "done", action: "retry" });
		expect(writes().map((call) => call.method)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		expect(events.map((event) => event.kind)).toEqual(["retried"]);
	});

	it("worker が動いている子 Issue は、worker のやり直しの文言で断る", async () => {
		const running = {
			repo,
			issueNumber: 50,
			workflow: "issue-worker",
			runId: "99",
			status: "running",
		} as RunRecord;
		const { tool, context, writes } = setup({ active: [running] });
		expect(
			await refusal(tool.run({ target: "#50", instruction: null }, context())),
		).toBe(
			words.retryRunning(
				"#50",
				"issue-worker",
				`https://github.com/${repo}/actions/runs/99`,
			),
		);
		expect(writes()).toEqual([]);
	});

	it("worker のラベルがまだ無い子 Issue は、本文に訂正を追記する", async () => {
		const { tool, context, writes } = setup({ labels: [] });
		const output = await tool.run(
			{ target: "#50", instruction: "通知はメールではなく Slack に送る" },
			context(),
		);
		expect(output).toMatchObject({ status: "done", action: "amend" });
		expect(writes().map((call) => call.method)).toEqual(["updateIssueBody"]);
	});

	it("チャンネルとは別の repo の、worker のラベルがまだ無い子 Issue は、何も書かずに断る", async () => {
		const other: RepoName = "omni-stove/other";
		const { tool, context, writes, issues, links } = setup();
		issues.set(`${other}#7`, {
			state: "open",
			closeReason: null,
			labels: [],
			body: "やること",
		});
		links.set(`${other}#7`, {
			repo: other,
			issueNumber: 7,
			threadId: "slack:C2:2.0",
			parentIssueNumber: 3,
			kind: "child",
		});
		expect(
			await refusal(
				tool.run(
					{ target: `${other}#7`, instruction: "通知は Slack に送る" },
					context(),
				),
			),
		).toBe(words.amendOtherRepo(`${other}#7`, repo));
		expect(writes()).toEqual([]);
	});

	it("worker のラベルがまだ無い子 Issue に指示が無ければ、何も書かずに断る", async () => {
		const { tool, context, writes } = setup({ labels: [] });
		expect(
			await refusal(tool.run({ target: "#50", instruction: "  " }, context())),
		).toBe(changeRequestWords("ja").correctionNeeded(`${repo}#50`));
		expect(writes()).toEqual([]);
	});

	it("計画中の依頼は、指示が無ければ決まった文で計画し直す", async () => {
		const { tool, context, writes } = setup({ status: "planning" });
		const output = await tool.run(
			{ target: null, instruction: null },
			context(),
		);
		expect(output).toMatchObject({ status: "done", action: "plan_again" });
		const [comment] = writes();
		expect(comment?.method).toBe("commentOnIssue");
		expect((comment?.input as { body: string } | undefined)?.body).toContain(
			REPLAN_WITHOUT_INSTRUCTION,
		);
	});

	it("同じスレッドの前の依頼の親 Issue を指すと、その依頼を計画し直す", async () => {
		const { tool, context, writes, run } = setup({ status: "planning" });
		run(
			"INSERT INTO requests (repo, issue_number, status, requested_by_platform, requested_by_user_id, created_at, updated_at) VALUES (?, 80, 'planning', 'slack', 'U1', 1, 1)",
			repo,
		);
		const output = await tool.run(
			{ target: "#42", instruction: "API の版を上げる" },
			context(),
		);
		expect(output).toMatchObject({
			status: "done",
			action: "plan_again",
			url: `https://github.com/${repo}/issues/42`,
		});
		expect(
			writes().map((call) => (call.input as { issue: number }).issue),
		).toEqual([42, 42, 42]);
	});

	it("worker が動く子が複数あれば、何も書かずに候補を返す", async () => {
		const { tool, context, writes, issues, subIssues } = setup();
		issues.set(`${repo}#51`, {
			state: "closed",
			closeReason: "completed",
			labels: ["bug"],
			title: "ログインを直す",
		});
		subIssues.set(`${repo}#42`, [
			{ repo, number: 50 },
			{ repo, number: 51 },
		]);
		const output = await tool.run(
			{ target: null, instruction: "直す" },
			context(),
		);
		expect(output).toEqual({
			status: "ask_target",
			candidates: [
				{
					name: "#50",
					number: 50,
					title: "Issue 50",
					state: "open",
					url: `https://github.com/${repo}/issues/50`,
				},
				{
					name: "#51",
					number: 51,
					title: "ログインを直す",
					state: "closed",
					url: `https://github.com/${repo}/issues/51`,
				},
			],
		});
		expect(writes()).toEqual([]);
	});
});
