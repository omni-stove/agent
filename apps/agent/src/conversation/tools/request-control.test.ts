import { describe, expect, it } from "vitest";
import {
	ENGLISH_THREAD_INSTRUCTION,
	PLANNER_PLAN_MARKER,
} from "../../github/parent-issue";
import type { Locale } from "../../i18n/locale";
import { fakeMetrics } from "../../metrics/fake-metrics.test-helper";
import { ThreadStore } from "../../questions/store";
import {
	alice,
	fakeGitHubOperations,
	fakeUsers,
	forbidden,
	insertRequest,
	mallory,
	threadDatabase,
} from "../../questions/thread.test-helper";
import type { ReferenceLedger, ReferenceReader } from "../../references/types";
import type {
	IssueUnlinker,
	RepoName,
	RequestStatus,
	ToolContext,
} from "../../types";
import { ToolError } from "../errors";
import { postedRejection } from "../posted-error.test-helper";
import { REPLAN_HEADING, replan } from "../request-actions/replan";
import { proposePlanTool } from "./propose-plan";
import { requestTool } from "./request";
import { requestWords } from "./request-messages";

const repo: RepoName = "omni-stove/agent";
const threadId = "slack:C1:1.0";
const threadUrl = "https://example.slack.com/archives/C1/p1";
const parentUrl = `https://github.com/${repo}/issues/42`;
const requestBody = `通知を Slack にも送りたい\n\n---\n\n依頼のスレッド: ${threadUrl}\n`;
const CANCEL = { operation: "cancel" } as const;

/** What `requestTool` needs besides the thread, offering every operation; `read` and `change` are not called here. */
const OFFER_ALL = {
	runs: { activeOn: async () => [] },
	ledger: { list: async () => [] } as unknown as ReferenceLedger,
	links: { find: async () => null, unlink: async () => {} },
	decisions: {
		open: () => [],
		answer: async () => ({ kind: "unregistered" as const }),
	},
	repo,
	questions: null,
	blocked: null,
	unfiled: null,
	unasked: null,
};

/**
 * A thread whose request on parent #42 is in `initial`, with `request` (as `cancel`) and the re-plan `request`'s
 * `change` hands a change to (`replan` of the request actions, asked for by alice) over the fake GitHub.
 */
function setup(initial: RequestStatus) {
	const run = threadDatabase();
	let now = 1000;
	const store = new ThreadStore(
		run,
		() => now++,
		() => "ja",
	);
	const fake = fakeGitHubOperations();
	const unlinked: Parameters<IssueUnlinker["unlink"]>[0][] = [];
	const links: IssueUnlinker = {
		async unlink(input) {
			unlinked.push(input);
		},
	};
	const users = fakeUsers();
	const metrics = fakeMetrics();
	const deps = { store, github: fake.github, users, events: metrics.eventLog };
	const requestId = insertRequest(run, initial);
	return {
		...fake,
		store,
		users,
		unlinked,
		metrics,
		events: metrics.events,
		replan: (note: string, locale: Locale = "ja") =>
			replan(
				{ store, github: fake.github, links, events: metrics.eventLog },
				{ note, login: "alice-gh", threadId, locale },
			),
		cancel: requestTool({ ...deps, ...OFFER_ALL, schedule: async () => {} }),
		context: (user = alice, locale: Locale = "ja") =>
			({
				threadId,
				user,
				locale,
				timeZone: "Asia/Tokyo",
			}) as unknown as ToolContext,
		methods: () => fake.calls.map((call) => call.method),
		status: () => store.request(requestId)?.status,
	};
}

/** A filed request whose parent #42 has the planner's plan in its body and the given sub-issues. */
function filed(
	children: { number: number; labels: string[]; state?: "open" | "closed" }[],
	parentLabels: string[] = [],
) {
	const fixture = setup("filed");
	fixture.issues.set(`${repo}#42`, {
		state: "open",
		closeReason: null,
		labels: parentLabels,
		body: `${requestBody}\n${PLANNER_PLAN_MARKER}\n\n## 計画\n\n- #50 を手で確かめる\n`,
	});
	for (const child of children) {
		const state = child.state ?? "open";
		fixture.issues.set(`${repo}#${child.number}`, {
			state,
			closeReason: state === "closed" ? "completed" : null,
			labels: child.labels,
		});
	}
	fixture.subIssues.set(
		`${repo}#42`,
		children.map((child) => ({ repo, number: child.number })),
	);
	return fixture;
}

function bodyOf(input: unknown): string {
	return (input as { body: string }).body;
}

describe("request の change の計画のやり直し", () => {
	it("計画中なら note をコメントして planning を付け直し、計画中のままにする", async () => {
		const { replan, calls, methods, status, events } = setup("planning");
		const output = await replan(
			"planner が失敗したのでもう一度。通知先は #ops にする",
		);
		expect(events).toEqual([
			{
				threadId,
				repo,
				issueNumber: 42,
				kind: "replanned",
				detail: { from: "planning", withdrawn: 0 },
			},
		]);
		expect(methods()).toEqual(["commentOnIssue", "removeLabel", "addLabels"]);
		expect(calls[0]?.input).toMatchObject({ repo, issue: 42 });
		const comment = bodyOf(calls[0]?.input);
		expect(comment).toContain(REPLAN_HEADING);
		expect(comment).toContain(
			"> planner が失敗したのでもう一度。通知先は #ops にする",
		);
		expect(comment).toContain("- 求めた人: alice-gh");
		expect(comment).not.toContain("最初から調べ直して");
		expect(calls[1]?.input).toEqual({ repo, issue: 42, label: "planning" });
		expect(calls[2]?.input).toEqual({ repo, issue: 42, labels: ["planning"] });
		expect(status()).toBe("planning");
		expect(output).toEqual({
			issueUrl: parentUrl,
			commentUrl: `${parentUrl}#issuecomment-1`,
			previousStatus: "planning",
			withdrawnIssues: [],
		});
		expect(
			requestWords("ja").replanning(output.issueUrl, output.withdrawnIssues),
		).toBe(`計画し直しています: ${parentUrl}`);
	});

	it("回答待ちなら同じ順で書き、依頼を計画中に戻す", async () => {
		const { replan, methods, status } = setup("waiting");
		const output = await replan(
			"「置き換える」と答えたが、古い画面は残す方に訂正する",
		);
		expect(methods()).toEqual(["commentOnIssue", "removeLabel", "addLabels"]);
		expect(status()).toBe("planning");
		expect(output.previousStatus).toBe("waiting");
	});

	it("回答待ちでコメントに失敗したら回答待ちに戻し、何も済んでいないと返す", async () => {
		const { replan, failComment, methods, status, events } = setup("waiting");
		failComment.push(forbidden());
		const run = replan("やり直し");
		await expect(run).rejects.toThrow(ToolError);
		await expect(run).rejects.toThrow("済んだ操作はありません");
		await expect(run).rejects.toThrow(forbidden().reason);
		await expect(run).rejects.toThrow("依頼は回答待ちのままです");
		await expect(postedRejection(run)).resolves.toContain(forbidden().reason);
		expect(methods()).toEqual(["commentOnIssue"]);
		expect(status()).toBe("waiting");
		expect(events).toEqual([]);
	});

	it("回答待ちから計画中に移せなければ、状態が変わったことをそのまま投稿する", async () => {
		const { replan, store, methods } = setup("waiting");
		const request = store.latestRequest();
		if (request === null) {
			throw new Error("no request");
		}
		const latestRequest = store.latestRequest.bind(store);
		store.latestRequest = () => {
			const read = latestRequest();
			// Another turn moves the request on right after this one has read it.
			store.transition(request.id, "waiting", "cancelled");
			return read;
		};
		await expect(postedRejection(replan("やり直し"))).resolves.toBe(
			requestWords("ja").changedMeanwhile,
		);
		expect(methods()).toEqual([]);
	});

	it("記録に失敗しても計画し直す", async () => {
		const { replan, metrics, status } = setup("waiting");
		metrics.failing = true;
		const output = await replan("やり直し");
		expect(output.previousStatus).toBe("waiting");
		expect(status()).toBe("planning");
	});

	it("起票済みで子が manual だけなら、閉じて外し、計画の節を消してから最初から計画させる", async () => {
		const fixture = filed([
			{ number: 50, labels: ["manual"] },
			{ number: 51, labels: ["Manual"], state: "closed" },
		]);
		const { replan, calls, methods, status, issues } = fixture;
		const output = await replan("前提が違った。CSV ではなく JSON で出力する");
		expect(methods()).toEqual([
			"getIssue",
			"listSubIssues",
			"closeIssue",
			"removeSubIssue",
			"removeSubIssue",
			"updateIssueBody",
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		expect(calls[2]?.input).toEqual({
			repo,
			issue: 50,
			reason: "not_planned",
		});
		expect(fixture.unlinked).toEqual([
			{ repo, parentIssueNumber: 42, issueNumber: 50 },
			{ repo, parentIssueNumber: 42, issueNumber: 51 },
		]);
		expect(issues.get(`${repo}#50`)).toMatchObject({
			state: "closed",
			closeReason: "not_planned",
		});
		expect(issues.get(`${repo}#51`)?.closeReason).toBe("completed");
		expect(fixture.subIssues.get(`${repo}#42`)).toEqual([]);
		expect(issues.get(`${repo}#42`)?.body).toBe(requestBody);
		const comment = bodyOf(calls[6]?.input);
		expect(comment).toContain("最初から調べ直して");
		expect(comment).toContain("> 前提が違った。CSV ではなく JSON で出力する");
		expect(status()).toBe("planning");
		expect(output).toMatchObject({
			previousStatus: "filed",
			withdrawnIssues: ["#50", "#51"],
		});
		expect(
			requestWords("ja").replanning(output.issueUrl, output.withdrawnIssues),
		).toBe(
			`計画し直しています: ${parentUrl}\n取り下げた manual の Issue: #50、#51`,
		);
		expect(fixture.events.map((event) => event.detail)).toEqual([
			{ from: "filed", withdrawn: 2 },
		]);
	});

	it("起票済みで manual 以外の子があれば断り、GitHub に何も書かない", async () => {
		const fixture = filed([
			{ number: 50, labels: ["manual"] },
			{ number: 51, labels: ["implementation"] },
		]);
		const run = fixture.replan("やり直し");
		await expect(run).rejects.toThrow(ToolError);
		await expect(run).rejects.toThrow("manual 以外のもの（#51）");
		await expect(run).rejects.toThrow("新しいスレッドで依頼し直して");
		await expect(postedRejection(run)).resolves.toContain(
			"manual 以外のもの（#51）",
		);
		expect(fixture.methods()).toEqual(["getIssue", "listSubIssues"]);
		expect(fixture.unlinked).toEqual([]);
		expect(fixture.status()).toBe("filed");
	});

	it("起票済みから計画中に移せなければ、状態が変わったことをそのまま投稿する", async () => {
		const fixture = filed([]);
		const request = fixture.store.latestRequest();
		if (request === null) {
			throw new Error("no request");
		}
		const latestRequest = fixture.store.latestRequest.bind(fixture.store);
		fixture.store.latestRequest = () => {
			const read = latestRequest();
			fixture.store.transition(request.id, "filed", "cancelled");
			return read;
		};
		await expect(postedRejection(fixture.replan("やり直し"))).resolves.toBe(
			requestWords("ja").changedMeanwhile,
		);
		expect(fixture.methods()).toEqual([]);
	});

	it("起票済みで親に issue-worker のラベルがあれば断り、GitHub に何も書かない", async () => {
		const fixture = filed([], ["planning", "implementation"]);
		await expect(fixture.replan("やり直し")).rejects.toThrow(
			"issue-worker のラベル（implementation）",
		);
		expect(fixture.methods()).toEqual(["getIssue", "listSubIssues"]);
		expect(fixture.status()).toBe("filed");
	});

	it("起票済みで途中で失敗したら起票済みに戻し、済んだ操作を返す", async () => {
		const fixture = filed([{ number: 50, labels: ["manual"] }]);
		fixture.failComment.push(forbidden());
		const run = fixture.replan("やり直し");
		await expect(run).rejects.toThrow(
			"済んだ操作: manual の #50 を閉じた、#50 を sub-issue から外した、親 Issue の本文から計画の節を消した。",
		);
		await expect(run).rejects.toThrow("依頼は起票済みのままです");
		expect(fixture.status()).toBe("filed");
	});

	it("取り消し済みの依頼は計画し直さず、理由をそのまま投稿する", async () => {
		const { replan, methods } = setup("cancelled");
		await expect(postedRejection(replan("やり直し"))).resolves.toBe(
			requestWords("ja").nothingToReplan,
		);
		expect(methods()).toEqual([]);
	});

	it("日本語のスレッドではコメントに言語の指示を足さない", async () => {
		const { replan, calls } = setup("planning");
		await replan("やり直し");
		expect(bodyOf(calls[0]?.input)).not.toContain(ENGLISH_THREAD_INSTRUCTION);
	});

	it("英語のスレッドでは、英語で書くよう求める一文をコメントに足し、返事も英語で書く", async () => {
		const fixture = filed([
			{ number: 50, labels: ["manual"] },
			{ number: 51, labels: ["manual"], state: "closed" },
		]);
		const output = await fixture.replan("Output JSON instead of CSV", "en");
		const comment = bodyOf(fixture.calls[6]?.input);
		expect(comment).toContain(REPLAN_HEADING);
		expect(comment).toContain(ENGLISH_THREAD_INSTRUCTION);
		expect(comment).toContain("> Output JSON instead of CSV");
		expect(
			requestWords("en").replanning(output.issueUrl, output.withdrawnIssues),
		).toBe(`Planning again: ${parentUrl}\nWithdrawn manual issues: #50, #51`);
	});

	it("英語のスレッドでは断る理由と途中で止まった理由を英語で書く", async () => {
		const refused = filed([{ number: 51, labels: ["implementation"] }]);
		await expect(refused.replan("redo", "en")).rejects.toThrow(
			"Filed child issues other than manual ones (#51) exist, so work may have started. This request cannot be planned again; make what you want changed as a new request in a new thread",
		);

		const failing = filed([{ number: 50, labels: ["manual"] }]);
		failing.failComment.push(forbidden());
		const run = failing.replan("redo", "en");
		await expect(run).rejects.toThrow(
			`Planning the parent issue ${parentUrl} again stopped part-way. Done so far: closed the manual issue #50, detached #50 from the sub-issues, removed the plan from the parent issue's body. Why it failed: `,
		);
		await expect(run).rejects.toThrow(
			"The request is still filed. Ask to plan it again and it continues from the remaining steps",
		);

		const { replan } = setup("cancelled");
		await expect(replan("redo", "en")).rejects.toThrow(
			"This thread has no request that can be planned again. Make a new request",
		);
	});
});

describe("request: cancel", () => {
	function proposePlan(fixture: ReturnType<typeof setup>) {
		const reader: ReferenceReader = {
			async read() {
				throw new Error("not used in these tests");
			},
		};
		const ledger: ReferenceLedger = {
			async add() {
				throw new Error("not used in these tests");
			},
			async list() {
				throw new Error("not used in these tests");
			},
			async remove() {
				throw new Error("not used in these tests");
			},
		};
		return proposePlanTool({
			store: fixture.store,
			github: fixture.github,
			users: fixture.users,
			directory: { async link() {} },
			reader,
			ledger,
			files: {
				async download() {
					throw new Error("not used in these tests");
				},
			},
			repo,
			threadId,
			threadUrl,
			requests: { recentRequests: async () => [] },
			runs: { activeOn: async () => [] },
		});
	}

	it("計画中の依頼は planning を外して親 Issue を not_planned で閉じ、取り消す", async () => {
		const { cancel, context, calls, methods, status, events } =
			setup("planning");
		const output = await cancel.run(CANCEL, context());
		expect(events).toEqual([
			{
				threadId,
				repo,
				issueNumber: 42,
				kind: "cancelled",
				detail: { from: "planning" },
			},
		]);
		expect(methods()).toEqual(["removeLabel", "closeIssue"]);
		expect(calls[0]?.input).toEqual({ repo, issue: 42, label: "planning" });
		expect(calls[1]?.input).toEqual({
			repo,
			issue: 42,
			reason: "not_planned",
		});
		expect(status()).toBe("cancelled");
		expect(output).toEqual({
			reply: `依頼を取り消しました: ${parentUrl}`,
			issue_url: parentUrl,
		});
	});

	it("回答待ちの依頼も同じ順で取り消す", async () => {
		const { cancel, context, methods, status } = setup("waiting");
		await cancel.run(CANCEL, context());
		expect(methods()).toEqual(["removeLabel", "closeIssue"]);
		expect(status()).toBe("cancelled");
	});

	it("取り消した後は同じスレッドで propose_plan が通る", async () => {
		const fixture = setup("planning");
		const input = {
			request: "CSV 出力を足して",
			title: "CSV 出力",
			delegate_all: false,
		};
		await expect(
			postedRejection(proposePlan(fixture).run(input, fixture.context())),
		).resolves.toBe(requestWords("ja").unfinishedRequest);
		await fixture.cancel.run(CANCEL, fixture.context());
		const output = await proposePlan(fixture).run(input, fixture.context());
		expect(output).toMatchObject({
			filed: true,
			issue_url: "https://github.com/x/y/1",
		});
		expect(fixture.methods().slice(-2)).toEqual([
			"createIssue",
			"addAssignees",
		]);
		expect(fixture.store.latestRequest()).toMatchObject({
			status: "planning",
			issueNumber: 1,
		});
		expect(fixture.status()).toBe("cancelled");
	});

	it("起票済みの依頼は断り、GitHub に何も書かず、理由をそのまま投稿する", async () => {
		const { cancel, context, methods, status } = setup("filed");
		await expect(postedRejection(cancel.run(CANCEL, context()))).resolves.toBe(
			requestWords("ja").filedCannotCancel,
		);
		expect(methods()).toEqual([]);
		expect(status()).toBe("filed");
	});

	it("依頼が無いか取り消し済みのスレッドでは、取り消せない理由をそのまま投稿する", async () => {
		const empty = setup("planning");
		const bare = requestTool({
			store: new ThreadStore(threadDatabase(), undefined, () => "ja"),
			github: empty.github,
			users: empty.users,
			events: empty.metrics.eventLog,
			schedule: async () => {},
			...OFFER_ALL,
		});
		await expect(
			postedRejection(bare.run(CANCEL, empty.context())),
		).resolves.toBe(requestWords("ja").nothingToCancel);
		const cancelled = setup("cancelled");
		await expect(
			postedRejection(cancelled.cancel.run(CANCEL, cancelled.context())),
		).resolves.toBe(requestWords("ja").nothingToCancel);
		expect(cancelled.methods()).toEqual([]);
	});

	it("親 Issue を作っている途中の依頼は、待つよう理由をそのまま投稿する", async () => {
		const run = threadDatabase();
		const store = new ThreadStore(run, undefined, () => "ja");
		store.openRequest({ repo, delegateAll: false, requestedBy: alice });
		const fixture = setup("planning");
		const cancel = requestTool({
			store,
			github: fixture.github,
			users: fixture.users,
			events: fixture.metrics.eventLog,
			schedule: async () => {},
			...OFFER_ALL,
		});
		await expect(
			postedRejection(cancel.run(CANCEL, fixture.context())),
		).resolves.toBe(requestWords("ja").parentBeingCreated);
	});

	it("親 Issue を閉じられなければ依頼をそのままにし、済んだ操作をそのまま投稿する", async () => {
		const { cancel, context, github, status, events } = setup("waiting");
		github.closeIssue = async () => {
			throw forbidden();
		};
		const run = cancel.run(CANCEL, context());
		await expect(run).rejects.toThrow("済んだ操作: planning を外した。");
		await expect(run).rejects.toThrow("依頼は回答待ちのままです");
		await expect(postedRejection(run)).resolves.toContain(forbidden().reason);
		expect(status()).toBe("waiting");
		expect(events).toEqual([]);
	});

	it("取り消す間に planner が子 Issue を起票していたら、そのことをそのまま投稿する", async () => {
		const { cancel, context, store, github } = setup("waiting");
		const request = store.latestRequest();
		if (request === null) {
			throw new Error("no request");
		}
		const closeIssue = github.closeIssue.bind(github);
		github.closeIssue = async (input) => {
			store.transition(request.id, "waiting", "filed");
			await closeIssue(input);
		};
		await expect(postedRejection(cancel.run(CANCEL, context()))).resolves.toBe(
			requestWords("ja").filedWhileCancelling(parentUrl),
		);
	});

	it("取り消し済みの依頼をもう一度取り消しても、二重に記録しない", async () => {
		const { cancel, context, store, github, events } = setup("waiting");
		const request = store.latestRequest();
		if (request === null) {
			throw new Error("no request");
		}
		const closeIssue = github.closeIssue.bind(github);
		github.closeIssue = async (input) => {
			// Another turn cancels the request while this call waits on GitHub.
			store.transition(request.id, "waiting", "cancelled");
			await closeIssue(input);
		};
		const output = await cancel.run(CANCEL, context());
		expect(output).toMatchObject({
			reply: `依頼を取り消しました: ${parentUrl}`,
		});
		expect(events).toEqual([]);
	});

	it("記録に失敗しても取り消す", async () => {
		const { cancel, context, metrics, status } = setup("waiting");
		metrics.failing = true;
		await cancel.run(CANCEL, context());
		expect(status()).toBe("cancelled");
	});

	it("英語のスレッドでは返事も断る理由も英語で書く", async () => {
		const english = setup("planning");
		await expect(
			english.cancel.run(CANCEL, english.context(alice, "en")),
		).resolves.toEqual({
			reply: `Cancelled the request: ${parentUrl}`,
			issue_url: parentUrl,
		});

		const filedRequest = setup("filed");
		await expect(
			filedRequest.cancel.run(CANCEL, filedRequest.context(alice, "en")),
		).rejects.toThrow(
			"A request whose issues are filed cannot be cancelled. Close the child issues and turn the PRs back to drafts on GitHub",
		);

		const failing = setup("waiting");
		failing.github.closeIssue = async () => {
			throw forbidden();
		};
		const run = failing.cancel.run(CANCEL, failing.context(alice, "en"));
		await expect(run).rejects.toThrow(
			`Cancelling the request (${parentUrl}) stopped part-way. Done so far: removed planning. Why it failed: `,
		);
		await expect(run).rejects.toThrow(
			"The request is still waiting for answers. Ask to cancel it again",
		);
	});

	it("英語のスレッドの propose_plan は、英語で書くよう求める一文を親 Issue に足す", async () => {
		const fixture = setup("cancelled");
		const output = await proposePlan(fixture).run(
			{ request: "CSV 出力を足して", title: "CSV export", delegate_all: false },
			fixture.context(alice, "en"),
		);
		expect(output).toMatchObject({
			filed: true,
			reply: "Planning: https://github.com/x/y/1",
		});
		const created = fixture.calls.find((call) => call.method === "createIssue");
		expect(bodyOf(created?.input)).toBe(
			`CSV 出力を足して\n\n---\n\n依頼のスレッド: ${threadUrl}\n\n${ENGLISH_THREAD_INSTRUCTION}\n`,
		);
	});

	it("日本語のスレッドの propose_plan は親 Issue に言語の指示を足さない", async () => {
		const fixture = setup("cancelled");
		await proposePlan(fixture).run(
			{ request: "CSV 出力を足して", title: "CSV 出力", delegate_all: false },
			fixture.context(),
		);
		const created = fixture.calls.find((call) => call.method === "createIssue");
		expect(bodyOf(created?.input)).toBe(
			`CSV 出力を足して\n\n---\n\n依頼のスレッド: ${threadUrl}\n`,
		);
	});

	it("英語のスレッドの propose_plan は断る理由を英語で書く", async () => {
		const fixture = setup("planning");
		const english = fixture.context(alice, "en");
		await expect(
			proposePlan(fixture).run(
				{ request: "CSV 出力を足して", title: " ", delegate_all: false },
				english,
			),
		).rejects.toThrow("The issue title is empty");
		await expect(
			proposePlan(fixture).run(
				{
					request: "CSV 出力を足して",
					title: "CSV export",
					delegate_all: false,
				},
				english,
			),
		).rejects.toThrow(
			"This thread's request is still being planned or waiting for answers. Make another request in a new thread. To drop the current request, say you want to cancel it",
		);
		const cancelled = setup("cancelled");
		await expect(
			proposePlan(cancelled).run(
				{
					request: "CSV 出力を足して",
					title: "CSV export",
					delegate_all: false,
					related_issue_urls: ["https://github.com/acme/other/issues/1"],
				},
				cancelled.context(alice, "en"),
			),
		).rejects.toThrow(
			`Only issue URLs of ${repo} can be given as related requests: https://github.com/acme/other/issues/1`,
		);
	});

	it("未登録の人の取り消しは受け付けず、理由をそのまま投稿する", async () => {
		const { cancel, context, methods, status } = setup("planning");
		await expect(
			postedRejection(cancel.run(CANCEL, context(mallory))),
		).resolves.toMatch("GitHub との連携が要ります");
		expect(methods()).toEqual([]);
		expect(status()).toBe("planning");
	});
});
