import type { CardElement } from "chat";
import { describe, expect, it } from "vitest";
import { postedRejection } from "../conversation/posted-error.test-helper";
import { requestTool } from "../conversation/tools/request";
import type { RequestAnswerInput } from "../conversation/tools/request-answer";
import { OPEN_DEPS } from "../conversation/tools/request-open.test-helper";
import { GitHubError } from "../github/errors";
import type { Locale } from "../i18n/locale";
import { fakeMetrics } from "../metrics/fake-metrics.test-helper";
import { ThreadStore } from "../questions/store";
import {
	alice,
	bob,
	fakeGitHubOperations,
	fakeUsers,
	forbidden,
	insertRequest,
	mallory,
	THREAD_ID,
	threadDatabase,
} from "../questions/thread.test-helper";
import type { ReferenceLedger } from "../references/types";
import type { CiGateResult, IssueWorkerResult } from "../results/types";
import { ToolRegistry } from "../tools";
import type {
	ChatUser,
	GitHubOperations,
	IssueThreadLink,
	IssueWorkerDecision,
	PullRequestStall,
	ThreadGitHubEvent,
	ToolContext,
	WorkflowResultEnvelope,
} from "../types";
import { type DecisionActionEvent, handleDecisionAction } from "./actions";
import type { AnswerDecisionOutput } from "./answer-decision-tool";
import { decisionCard, parseDecisionAction } from "./card";
import { DECISION_HEADING } from "./comment";
import { DecisionDesk } from "./desk";
import { DecisionStore, STALE_RESUMING_MS } from "./store";

interface CardButton {
	id: string;
	label: string;
	value?: string;
	style?: string;
}

function walk(node: unknown, visit: (node: Record<string, unknown>) => void) {
	if (typeof node !== "object" || node === null) {
		return;
	}
	const record = node as Record<string, unknown>;
	visit(record);
	if (Array.isArray(record.children)) {
		for (const child of record.children) {
			walk(child, visit);
		}
	}
}

function buttons(card: CardElement): CardButton[] {
	const found: CardButton[] = [];
	walk(card, (node) => {
		if (node.type === "button") {
			found.push(node as unknown as CardButton);
		}
	});
	return found;
}

function texts(card: CardElement): string[] {
	const found: string[] = [];
	walk(card, (node) => {
		if (node.type === "text" && typeof node.content === "string") {
			found.push(node.content);
		}
	});
	return found;
}

function buttonLabelled(card: CardElement, label: string): CardButton {
	const button = buttons(card).find((candidate) => candidate.label === label);
	if (button === undefined) {
		throw new Error(`no button ${label} on the card`);
	}
	return button;
}

const decision: IssueWorkerDecision = {
	reason: "既存の通知設定画面と新しい画面のどちらを残しますか？",
	options: [
		{ id: "replace", label: "置き換える", description: "古い画面を消す" },
		{ id: "keep", label: "並べて残す", description: "設定から隠す" },
	],
	recommended: "replace",
};

const child: IssueThreadLink = {
	repo: "omni-stove/agent",
	issueNumber: 43,
	threadId: "slack:C1:1.0",
	parentIssueNumber: 42,
	kind: "child",
};

/** An issue-worker result envelope of run `runId` about #43, by default asking {@link decision} on PR #7. */
function workerResult(
	overrides: Partial<IssueWorkerResult> = {},
	runId = "100",
): WorkflowResultEnvelope {
	return {
		kind: "issue-worker",
		repo: "omni-stove/agent",
		run_id: runId,
		run_url: `https://github.com/omni-stove/agent/actions/runs/${runId}`,
		job_result: "success",
		result: {
			mode: "implementation",
			issue: 43,
			label: "implementation",
			pr: 7,
			needs_decision: decision,
			...overrides,
		},
	};
}

/** A CI Gate result envelope of run `runId` about PR #7. */
function ciGateResult(
	outcome: CiGateResult["outcome"] = "autofix_given_up",
	runId = "200",
): WorkflowResultEnvelope {
	return {
		kind: "ci-gate",
		repo: "omni-stove/agent",
		run_id: runId,
		run_url: `https://github.com/omni-stove/agent/actions/runs/${runId}`,
		job_result: "success",
		result: { pr: 7, outcome },
	};
}

/**
 * A desk over a fresh thread database of `locale` with a request on parent issue #42. `failLabels` makes the
 * next `addLabels` calls throw (one per entry, popped in order); `advance` moves the clock on by `ms`.
 */
function setup(locale: Locale = "ja") {
	const run = threadDatabase();
	let now = 1000;
	const clock = () => now++;
	const advance = (ms: number) => {
		now += ms;
	};
	const threadLocale = () => locale;
	const store = new DecisionStore(run, clock, threadLocale);
	const fake = fakeGitHubOperations();
	const failLabels: Error[] = [];
	const github: GitHubOperations = {
		...fake.github,
		async addLabels(input) {
			await fake.github.addLabels(input);
			const failure = failLabels.shift();
			if (failure !== undefined) {
				throw failure;
			}
		},
	};
	const metrics = fakeMetrics();
	const desk = new DecisionDesk({
		decisions: store,
		requests: new ThreadStore(run, clock, threadLocale),
		users: fakeUsers(),
		github,
		events: metrics.eventLog,
		threadId: THREAD_ID,
		locale: threadLocale,
	});
	const requestId = insertRequest(run, "filed");
	return { run, store, desk, requestId, failLabels, metrics, advance, ...fake };
}

async function asked(
	desk: DecisionDesk,
	envelope: WorkflowResultEnvelope = workerResult(),
	issue: IssueThreadLink = child,
) {
	const outcome = await desk.ask(issue, envelope);
	if (outcome.kind !== "asked") {
		throw new Error(`expected the ask to be recorded, got ${outcome.kind}`);
	}
	return outcome.decision;
}

/**
 * Presses `button` as `user` through the Chat SDK handler in a thread of `locale`, and records what it did to
 * the thread.
 */
async function press(
	desk: DecisionDesk,
	button: CardButton,
	user: ChatUser,
	locale: Locale = "ja",
) {
	const edits: CardElement[] = [];
	const ephemerals: string[] = [];
	const posts: string[] = [];
	const event: DecisionActionEvent = {
		actionId: button.id,
		value: button.value,
		user: { userId: user.userId },
		threadId: "slack:C1:1.0",
		messageId: "1.1",
		adapter: {
			name: "slack",
			async editMessage(_threadId, _messageId, card) {
				edits.push(card);
			},
		},
		thread: {
			async post(message) {
				posts.push(message);
			},
			async postEphemeral(_user, message) {
				ephemerals.push(message);
			},
		},
	};
	const handled = await handleDecisionAction(
		event,
		(payload, presser) => desk.press(payload, presser),
		locale,
	);
	return { handled, edits, ephemerals, posts, card: edits.at(-1) };
}

function methods(calls: { method: string }[]) {
	return calls.map((call) => call.method);
}

describe("issue-worker の result の needs_decision を受ける", () => {
	it("理由と選択肢を記録し、選択肢・任せるのボタン付きのカードを返す", async () => {
		const { desk, store, requestId } = setup();
		const recorded = await asked(desk);
		expect(recorded).toMatchObject({
			requestId,
			repo: "omni-stove/agent",
			issueNumber: 43,
			prNumber: 7,
			runId: "100",
			origin: "issue-worker",
			reason: decision.reason,
			recommended: "replace",
			resumeLabel: "implementation",
			resume: "pending",
			answer: null,
		});
		expect(store.open().map((open) => open.id)).toEqual([recorded.id]);

		const card = decisionCard(recorded, "ja");
		expect(buttons(card).map((button) => button.label)).toEqual([
			"置き換える（推奨）",
			"並べて残す",
			"任せる",
		]);
		expect(texts(card)).toContain(`🤔 ${decision.reason}`);
		expect(card.children).toContainEqual({
			type: "link",
			label: "PR #7",
			url: "https://github.com/omni-stove/agent/pull/7",
		});
		const ids = buttons(card).map((button) => button.id);
		expect(new Set(ids).size).toBe(ids.length);
		const keep = buttonLabelled(card, "並べて残す");
		expect(parseDecisionAction(keep.id, keep.value)).toEqual({
			kind: "option",
			decision: recorded.id,
			option: "keep",
		});
	});

	it("選ぶと、result の label を Issue から外して付け直す", async () => {
		const { desk, calls } = setup();
		const recorded = await asked(
			desk,
			workerResult({ label: "agent-implement" }),
		);
		expect(recorded.resumeLabel).toBe("agent-implement");
		await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "並べて残す"),
			alice,
		);
		expect(calls.slice(1)).toEqual([
			{
				method: "removeLabel",
				input: {
					repo: "omni-stove/agent",
					issue: 43,
					label: "agent-implement",
				},
			},
			{
				method: "addLabels",
				input: {
					repo: "omni-stove/agent",
					issue: 43,
					labels: ["agent-implement"],
				},
			},
		]);
	});

	it("推奨が無ければ「任せる」を出さない", async () => {
		const { desk } = setup();
		const { recommended: _, ...withoutRecommendation } = decision;
		const recorded = await asked(
			desk,
			workerResult({ needs_decision: withoutRecommendation }),
		);
		expect(buttons(decisionCard(recorded, "ja")).map((b) => b.label)).toEqual([
			"置き換える",
			"並べて残す",
		]);
	});

	it("同じ run の result が2度届いても、カードを出した後なら出し直さない", async () => {
		const { desk } = setup();
		const first = await asked(desk);
		expect(await desk.ask(child, workerResult())).toEqual({
			kind: "asked",
			decision: first,
		});
		await desk.rememberCard(first.id, "1.1");
		expect(await desk.ask(child, workerResult())).toMatchObject({
			kind: "duplicate",
			decision: { id: first.id, cardMessageId: "1.1" },
		});
	});

	it("同じ run をやり直した attempt の needs_decision は、前の判断に答えた後でも新しいカードにする", async () => {
		const { desk, store } = setup();
		const first = await asked(desk);
		await desk.rememberCard(first.id, "1.1");
		store.decide({
			id: first.id,
			answer: { kind: "option", optionId: "keep" },
			decidedBy: alice,
		});
		const retried = await asked(desk, { ...workerResult(), run_attempt: 2 });
		expect(retried.id).not.toBe(first.id);
		expect(retried).toMatchObject({
			runId: "100",
			answer: null,
			cardMessageId: null,
		});
		expect(store.open().map((open) => open.id)).toEqual([retried.id]);
		expect(
			await desk.ask(child, { ...workerResult(), run_attempt: 2 }),
		).toEqual({ kind: "asked", decision: retried });
	});

	it("カードを出したら、親 Issue の依頼に decision_asked を1回だけ記録する", async () => {
		const { desk, metrics } = setup();
		const recorded = await asked(desk);
		const again = await asked(desk);
		expect(metrics.events).toEqual([]);
		await desk.rememberCard(recorded.id, "1.1");
		await desk.rememberCard(again.id, "1.2");
		expect(metrics.events).toEqual([
			{
				threadId: THREAD_ID,
				repo: "omni-stove/agent",
				issueNumber: 42,
				kind: "decision_asked",
				detail: { issue: 43, pr: 7, origin: "issue-worker" },
			},
		]);
	});

	it("記録に失敗してもカードは覚える", async () => {
		const { desk, store, metrics } = setup();
		const recorded = await asked(desk);
		metrics.failing = true;
		await desk.rememberCard(recorded.id, "1.1");
		expect(store.find(recorded.id)?.cardMessageId).toBe("1.1");
	});

	it("needs_decision の無い result、result の無い封筒、スレッドに無い依頼の result は記録しない", async () => {
		const { desk, store, calls } = setup();
		expect(
			(await desk.ask(child, workerResult({ needs_decision: undefined }))).kind,
		).toBe("ignored");
		expect(
			(
				await desk.ask(child, {
					...workerResult(),
					job_result: "failure",
					result: null,
				})
			).kind,
		).toBe("ignored");
		expect(
			(await desk.ask({ ...child, parentIssueNumber: 99 }, workerResult()))
				.kind,
		).toBe("ignored");
		expect(store.open()).toEqual([]);
		expect(calls).toEqual([]);
	});

	it("needs_decision の無い result でも、worker を起動したラベルを覚える", async () => {
		const { desk, store } = setup();
		await desk.ask(
			child,
			workerResult({ label: "agent-bug", needs_decision: undefined }),
		);
		expect(store.workerLabel("omni-stove/agent", 43)).toBe("agent-bug");
	});

	it("推奨が選択肢に無い問いは、理由を付けて断る", async () => {
		const { desk, store } = setup();
		const outcome = await desk.ask(
			child,
			workerResult({ needs_decision: { ...decision, recommended: "other" } }),
		);
		expect(outcome).toMatchObject({ kind: "rejected" });
		expect(outcome.kind === "rejected" && outcome.reason).toMatch(
			/推奨案 other が選択肢にありません/,
		);
		expect(store.open()).toEqual([]);
	});
});

describe("CI Gate の autofix_given_up を受ける", () => {
	it("再試行と手元で引き取るの決まった選択肢でカードを返し、再開には issue-worker の result の label を使う", async () => {
		const { desk, store, calls, requestId } = setup();
		await desk.ask(
			child,
			workerResult({ label: "agent-implement", needs_decision: undefined }),
		);
		const recorded = await asked(desk, ciGateResult());
		expect(recorded).toMatchObject({
			requestId,
			repo: "omni-stove/agent",
			issueNumber: 43,
			prNumber: 7,
			runId: "200",
			origin: "ci-gate",
			recommended: null,
			resumeLabel: "agent-implement",
			resume: "pending",
			answer: null,
		});
		expect(recorded.options.map((option) => option.id)).toEqual([
			"retry",
			"take-over",
		]);
		expect(store.open().map((open) => open.id)).toEqual([recorded.id]);
		expect(calls).toEqual([]);

		const card = decisionCard(recorded, "ja");
		expect(buttons(card).map((button) => button.label)).toEqual([
			"再試行する",
			"手元で引き取る",
		]);
		expect(texts(card)).toContain("🤔 自動修正を規定回数試しても直らない");
		expect(card.children).toContainEqual({
			type: "link",
			label: "PR #7",
			url: "https://github.com/omni-stove/agent/pull/7",
		});
	});

	it("merged と failed は何も聞かない", async () => {
		const { desk, store } = setup();
		expect((await desk.ask(child, ciGateResult("merged"))).kind).toBe(
			"ignored",
		);
		expect((await desk.ask(child, ciGateResult("failed"))).kind).toBe(
			"ignored",
		);
		expect(store.open()).toEqual([]);
	});

	it("「再試行する」を押すと、PR に決めたことを書き、Issue のラベルを外して付け直す", async () => {
		const { desk, calls, store } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await asked(desk, ciGateResult());
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "再試行する"),
			alice,
		);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("CI Gate の run 200");
		expect(body).toContain("これを前提に続けてください。");
		expect(body).toContain("- 選んだもの: 再試行する（`retry`）");
		expect(calls[2]?.input).toEqual({
			repo: "omni-stove/agent",
			issue: 43,
			labels: ["implementation"],
		});
		expect(store.find(recorded.id)?.resume).toBe("resumed");
		expect(texts(result.card as CardElement)).toContain("worker を再開");
	});

	it("「手元で引き取る」を押すと、PR に決めたことを書き、ラベルを外したまま worker を動かさない", async () => {
		const { desk, calls, store } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await asked(desk, ciGateResult());
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "手元で引き取る"),
			alice,
		);
		expect(methods(calls)).toEqual(["commentOnIssue", "removeLabel"]);
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("worker は再開しません");
		expect(calls[1]?.input).toEqual({
			repo: "omni-stove/agent",
			issue: 43,
			label: "implementation",
		});
		expect(store.find(recorded.id)).toMatchObject({
			resume: "resumed",
			answer: { optionId: "take-over", decidedBy: alice },
		});
		expect(texts(result.card as CardElement)).toContain(
			"Issue #43 から worker のラベル implementation を外した。続きは手元で",
		);
	});

	it("issue-worker の result が届いていなければ、Issue に付いている worker のラベルを使う", async () => {
		const { desk, issues, calls } = setup();
		issues.set("omni-stove/agent#43", {
			state: "open",
			closeReason: null,
			labels: ["enhancement", "prototype"],
		});
		const recorded = await asked(desk, ciGateResult());
		expect(recorded.resumeLabel).toBe("prototype");
		expect(methods(calls)).toEqual(["getIssue"]);
	});

	it.each([
		["worker のラベルが無い", ["enhancement"]],
		["worker のラベルが2つある", ["bug", "implementation"]],
	])("%s Issue では、理由を付けて断る", async (_, labels) => {
		const { desk, issues, store } = setup();
		issues.set("omni-stove/agent#43", {
			state: "open",
			closeReason: null,
			labels,
		});
		const outcome = await desk.ask(child, ciGateResult());
		expect(outcome).toMatchObject({ kind: "rejected" });
		expect(outcome.kind === "rejected" && outcome.reason).toMatch(
			/^PR #7 は自動修正で直らず: /,
		);
		expect(store.open()).toEqual([]);
	});

	it("Issue のラベルを読めなければ、記録せずに失敗する", async () => {
		const { desk, store } = setup();
		await expect(desk.ask(child, ciGateResult())).rejects.toBeInstanceOf(
			GitHubError,
		);
		expect(store.open()).toEqual([]);
	});

	it("自由入力の回答では worker を再開する", async () => {
		const { desk, calls } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await asked(desk, ciGateResult());
		const outcome = await desk.answer({
			decisionId: recorded.id,
			answer: { kind: "text", text: "テストの期待値はそのままで直して" },
			user: alice,
		});
		expect(outcome.kind).toBe("resumed");
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
	});
});

/** issue-worker's comment on #43 that run `runId` changed nothing, as the GitHub webhook passes it on. */
function noChange(
	message = "依頼の画面はすでに実装済みだった",
	runId = "300",
): Extract<ThreadGitHubEvent, { kind: "worker_no_change" }> {
	return {
		kind: "worker_no_change",
		deliveryId: `delivery-${runId}`,
		repo: "omni-stove/agent",
		issueNumber: 43,
		runId,
		runUrl: `https://github.com/omni-stove/agent/actions/runs/${runId}`,
		message,
	};
}

/** CI Gate's comment on PR #7 that run `runId` left it for a person, passed on for #43. */
function stalled(
	stall: PullRequestStall = "fix_gave_up",
	runId = "400",
): Extract<ThreadGitHubEvent, { kind: "pull_request_stalled" }> {
	return {
		kind: "pull_request_stalled",
		deliveryId: `delivery-${runId}`,
		repo: "omni-stove/agent",
		issueNumber: 43,
		prNumber: 7,
		stall,
		runId,
		runUrl: `https://github.com/omni-stove/agent/actions/runs/${runId}`,
	};
}

async function askedFromEvent(
	desk: DecisionDesk,
	event: Parameters<DecisionDesk["askFromEvent"]>[1],
) {
	const outcome = await desk.askFromEvent(child, event);
	if (outcome.kind !== "asked") {
		throw new Error(`expected the ask to be recorded, got ${outcome.kind}`);
	}
	return outcome.decision;
}

describe("worker が何も変更せずに終わった Issue", () => {
	it("worker の説明と「Issue を閉じる」のカードを返し、再開には Issue に付いている worker のラベルを使う", async () => {
		const { desk, issues } = setup();
		issues.set("omni-stove/agent#43", {
			state: "open",
			closeReason: null,
			labels: ["implementation"],
		});
		const recorded = await askedFromEvent(desk, noChange());
		expect(recorded).toMatchObject({
			issueNumber: 43,
			prNumber: null,
			runId: "300",
			origin: "no-change",
			recommended: null,
			resumeLabel: "implementation",
		});
		const card = decisionCard(recorded, "ja");
		expect(buttons(card).map((button) => button.label)).toEqual([
			"Issue を閉じる",
		]);
		expect(texts(card).join("\n")).toContain(
			"worker の説明: 依頼の画面はすでに実装済みだった",
		);
		expect(card.children).toContainEqual({
			type: "link",
			label: "Issue #43",
			url: "https://github.com/omni-stove/agent/issues/43",
		});
	});

	it("「Issue を閉じる」を押すと、Issue に決めたことを書いて閉じ、worker は動かさない", async () => {
		const { desk, calls, issues, store } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await askedFromEvent(desk, noChange());
		issues.set("omni-stove/agent#43", {
			state: "open",
			closeReason: null,
			labels: ["implementation"],
		});
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "Issue を閉じる"),
			alice,
		);
		expect(methods(calls)).toEqual(["commentOnIssue", "closeIssue"]);
		expect(calls[0]?.input).toMatchObject({ issue: 43 });
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("worker の run 300 が何も変更せずに終わった");
		expect(body).toContain("この Issue を閉じます。");
		expect(calls[1]?.input).toEqual({
			repo: "omni-stove/agent",
			issue: 43,
			reason: "completed",
		});
		expect(store.find(recorded.id)?.resume).toBe("resumed");
		expect(texts(result.card as CardElement)).toContain("Issue #43 を閉じた");
	});

	it("自由入力の指示は Issue に書き、worker のラベルを付け直して再開する", async () => {
		const { desk, calls } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await askedFromEvent(desk, noChange());
		const outcome = await desk.answer({
			decisionId: recorded.id,
			answer: { kind: "text", text: "設定画面のほうに足して" },
			user: alice,
		});
		expect(outcome.kind).toBe("resumed");
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("- 回答（自由入力）: 設定画面のほうに足して");
		expect(body).toContain("これを前提に続けてください。");
	});

	it("worker のラベルが分からなければ、説明を添えて知らせるだけにする", async () => {
		const { desk, issues, store } = setup();
		issues.set("omni-stove/agent#43", {
			state: "open",
			closeReason: null,
			labels: [],
		});
		const outcome = await desk.askFromEvent(child, noChange());
		expect(outcome.kind).toBe("rejected");
		expect(outcome.kind === "rejected" && outcome.reason).toContain(
			"worker の説明: 依頼の画面はすでに実装済みだった",
		);
		expect(store.open()).toEqual([]);
	});

	it("同じ run のコメントが2度届いても、1つしか記録しない", async () => {
		const { desk, store } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await askedFromEvent(desk, noChange());
		store.rememberCard(recorded.id, "1.5");
		expect((await desk.askFromEvent(child, noChange())).kind).toBe("duplicate");
		expect(store.open()).toHaveLength(1);
	});
});

describe("CI Gate が止めた PR", () => {
	it.each([
		["fix_gave_up", "🤔 自動修正を続けても CI かレビューの指摘が直らない"],
		["conflict", "🤔 base とコンフリクトしていて、このままではマージできない"],
	] as const)(
		"%s なら、やり直すか引き取るかのカードを返す",
		async (stall, why) => {
			const { desk } = setup();
			await desk.ask(child, workerResult({ needs_decision: undefined }));
			const recorded = await askedFromEvent(desk, stalled(stall));
			expect(recorded).toMatchObject({
				prNumber: 7,
				origin: "stuck-pr",
				runId: "400",
				recommended: null,
			});
			const card = decisionCard(recorded, "ja");
			expect(buttons(card).map((button) => button.label)).toEqual([
				"修正をやり直す",
				"手元で引き取る",
			]);
			expect(texts(card).join("\n")).toContain(why);
		},
	);

	it("「修正をやり直す」を押すと、PR に決めたことを書いて fix-request.yml に修正を頼み、ラベルは触らない", async () => {
		const { desk, calls, store } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await askedFromEvent(desk, stalled("conflict"));
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "修正をやり直す"),
			alice,
		);
		expect(methods(calls)).toEqual(["commentOnIssue", "requestFix"]);
		expect(calls[0]?.input).toMatchObject({ issue: 7 });
		expect(calls[1]?.input).toEqual({
			repo: "omni-stove/agent",
			pull: 7,
			request:
				"base とのコンフリクトがあれば解消し、CI の失敗と未解決のレビュー指摘が残っていれば直す。",
		});
		expect(store.find(recorded.id)?.resume).toBe("resumed");
		expect(texts(result.card as CardElement)).toContain("自動修正をやり直し");
	});

	it("自由入力の指示は PR に書き、修正の依頼にも添える", async () => {
		const { desk, calls } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await askedFromEvent(desk, stalled());
		await desk.answer({
			decisionId: recorded.id,
			answer: { kind: "text", text: "lint の設定は変えずに直して" },
			user: alice,
		});
		expect(methods(calls)).toEqual(["commentOnIssue", "requestFix"]);
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain(
			"自動修正とコンフリクトの解消をやり直してください。",
		);
		const request = (calls[1]?.input as { request: string } | undefined)
			?.request;
		expect(request).toMatch(/直し方の指示:\nlint の設定は変えずに直して$/);
	});

	it("「手元で引き取る」を押すと、worker のラベルを外すだけにする", async () => {
		const { desk, calls } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await askedFromEvent(desk, stalled());
		await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "手元で引き取る"),
			alice,
		);
		expect(methods(calls)).toEqual(["commentOnIssue", "removeLabel"]);
	});

	it("同じ PR の判断が決まるまでは、次の run のコメントで聞き直さない。決まった後なら聞く", async () => {
		const { desk, store } = setup();
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const first = await askedFromEvent(desk, stalled("fix_gave_up", "400"));
		expect(
			(await desk.askFromEvent(child, stalled("conflict", "401"))).kind,
		).toBe("ignored");
		await desk.answer({
			decisionId: first.id,
			answer: { kind: "option", optionId: "refix" },
			user: alice,
		});
		expect(
			(await desk.askFromEvent(child, stalled("fix_gave_up", "402"))).kind,
		).toBe("asked");
		expect(store.open()).toHaveLength(1);
	});

	it("修正を頼めなければ「送り直す」を出し、送り直すとコメントを重ねずに頼み直す", async () => {
		const { desk, calls, store, github, run } = setup();
		let failures = 1;
		const flaky = new DecisionDesk({
			decisions: store,
			requests: new ThreadStore(run, undefined, () => "ja"),
			users: fakeUsers(),
			events: fakeMetrics().eventLog,
			threadId: THREAD_ID,
			locale: () => "ja",
			github: {
				...github,
				async requestFix(input) {
					if (failures-- > 0) {
						throw forbidden();
					}
					return github.requestFix(input);
				},
			},
		});
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await askedFromEvent(desk, stalled());
		const failed = await flaky.answer({
			decisionId: recorded.id,
			answer: { kind: "option", optionId: "refix" },
			user: alice,
		});
		expect(failed.kind).toBe("resume_failed");
		expect(
			texts(decisionCard(store.find(recorded.id) ?? recorded, "ja")),
		).toContain(
			"決めたことを GitHub に書けなかったか、自動修正をやり直させられなかった。送り直して",
		);
		const resent = await flaky.resend({ decisionId: recorded.id, user: alice });
		expect(resent.kind).toBe("resumed");
		expect(methods(calls)).toEqual(["commentOnIssue", "requestFix"]);
	});
});

describe("カードのボタン", () => {
	it("登録者が選択肢を押すと、PR に決めたことをコメントし、Issue のラベルを外して付け直す", async () => {
		const { desk, calls, store } = setup();
		const recorded = await asked(desk);
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "並べて残す"),
			alice,
		);
		expect(result.handled).toBe(true);
		expect(result.ephemerals).toEqual([]);
		expect(result.posts).toEqual([]);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		const [comment, remove, add] = calls;
		expect(comment?.input).toMatchObject({
			repo: "omni-stove/agent",
			issue: 7,
		});
		const body = (comment?.input as { body: string } | undefined)?.body;
		expect(body).toContain(DECISION_HEADING);
		expect(body).toContain("run 100");
		expect(body).toContain("- 選んだもの: 並べて残す（`keep`）: 設定から隠す");
		expect(body).toContain("- 回答者: alice-gh");
		expect(body).not.toContain("@alice-gh");
		expect(remove?.input).toEqual({
			repo: "omni-stove/agent",
			issue: 43,
			label: "implementation",
		});
		expect(add?.input).toEqual({
			repo: "omni-stove/agent",
			issue: 43,
			labels: ["implementation"],
		});

		const decided = store.find(recorded.id);
		expect(decided).toMatchObject({
			resume: "resumed",
			commentUrl: "https://github.com/omni-stove/agent/issues/7#issuecomment-1",
			answer: {
				optionId: "keep",
				text: null,
				decidedBy: alice,
				delegated: false,
			},
		});
		expect(store.open()).toEqual([]);
		const card = result.card as CardElement;
		expect(buttons(card)).toEqual([]);
		expect(texts(card)).toContain("✅ 並べて残す（<@U1>）");
		expect(texts(card)).toContain("worker を再開");
	});

	it("PR が無ければ Issue にコメントする", async () => {
		const { desk, calls } = setup();
		const recorded = await asked(desk, workerResult({ pr: undefined }));
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "置き換える（推奨）"),
			alice,
		);
		expect(calls[0]?.input).toMatchObject({ issue: 43 });
		expect(texts(result.card as CardElement)).toContain("worker を再開");
	});

	it("「任せる」は推奨案を選んだものとして記録する", async () => {
		const { desk, store, calls } = setup();
		const recorded = await asked(desk);
		await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "任せる"),
			bob,
		);
		expect(store.find(recorded.id)?.answer).toMatchObject({
			optionId: "replace",
			decidedBy: bob,
			delegated: true,
		});
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("- agent に任せたか: 任せた（推奨案を選んだ扱い）");
	});

	it("未登録の人が押すと断り、何も記録せず GitHub にも書かない", async () => {
		const { desk, calls, store } = setup();
		const recorded = await asked(desk);
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "並べて残す"),
			mallory,
		);
		expect(result.ephemerals).toEqual([
			"登録されていないため回答できません。スレッドで agent に GitHub のユーザー名を伝えて連携してください",
		]);
		expect(result.edits).toEqual([]);
		expect(calls).toEqual([]);
		expect(store.find(recorded.id)?.answer).toBe(null);
	});

	it("決まった後に押されたボタンは、押した人にだけ決まっていることを伝える", async () => {
		const { desk, calls } = setup();
		const card = decisionCard(await asked(desk), "ja");
		await press(desk, buttonLabelled(card, "並べて残す"), alice);
		const again = await press(
			desk,
			buttonLabelled(card, "置き換える（推奨）"),
			bob,
		);
		expect(again.ephemerals).toEqual(["この判断はもう決まっています"]);
		expect(texts(again.card as CardElement)).toContain(
			"✅ 並べて残す（<@U1>）",
		);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
	});

	it("同時に押されても、GitHub に書くのは1度だけ", async () => {
		const { desk, calls } = setup();
		const card = decisionCard(await asked(desk), "ja");
		const [first, second] = await Promise.all([
			press(desk, buttonLabelled(card, "並べて残す"), alice),
			press(desk, buttonLabelled(card, "置き換える（推奨）"), bob),
		]);
		expect([...first.ephemerals, ...second.ephemerals]).toEqual([
			"この判断はもう決まっています",
		]);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
	});

	it("質問カードのボタンや壊れた値は扱わない", async () => {
		const { desk } = setup();
		expect(
			parseDecisionAction("question:rest", '{"kind":"resend","decision":1}'),
		).toBe(null);
		expect(parseDecisionAction("decision:0", "not json")).toBe(null);
		expect(
			parseDecisionAction("decision:0", '{"kind":"option","decision":1}'),
		).toBe(null);
		const result = await press(
			desk,
			{ id: "question:rest", label: "x", value: "{}" },
			alice,
		);
		expect(result.handled).toBe(false);
	});
});

describe("GitHub への書き込みの失敗", () => {
	it("コメントに失敗するとカードに「送り直す」を出し、理由をスレッドに書く。送り直すと再開する", async () => {
		const { desk, calls, failComment, store } = setup();
		const recorded = await asked(desk);
		failComment.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "並べて残す"),
			alice,
		);
		expect(failed.posts).toEqual([forbidden().reason]);
		expect(methods(calls)).toEqual(["commentOnIssue"]);
		expect(store.find(recorded.id)).toMatchObject({
			resume: "failed",
			commentUrl: null,
			answer: { optionId: "keep" },
		});
		const card = failed.card as CardElement;
		expect(buttons(card).map((button) => button.label)).toEqual(["送り直す"]);

		const resent = await press(desk, buttonLabelled(card, "送り直す"), bob);
		expect(resent.posts).toEqual([]);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		const body = (calls[1]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("- 回答者: alice-gh");
		expect(store.find(recorded.id)?.resume).toBe("resumed");
		expect(buttons(resent.card as CardElement)).toEqual([]);
	});

	it("ラベルの付け直しだけに失敗したら、送り直しでコメントを重ねない", async () => {
		const { desk, calls, failLabels } = setup();
		const recorded = await asked(desk);
		failLabels.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "並べて残す"),
			alice,
		);
		expect(failed.posts).toHaveLength(1);
		await press(
			desk,
			buttonLabelled(failed.card as CardElement, "送り直す"),
			alice,
		);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
			"removeLabel",
			"addLabels",
		]);
	});

	it("反映の途中で止まり resuming のまま残った判断は、10 分を過ぎてから「送り直す」で反映できる", async () => {
		const { desk, calls, store, advance } = setup();
		const recorded = await asked(desk);
		// The Durable Object was evicted between `decide` and GitHub's answer, so nothing settled the decision.
		const stuck = store.decide({
			id: recorded.id,
			answer: { kind: "option", optionId: "keep" },
			decidedBy: alice,
		});
		const card = decisionCard(stuck, "ja");
		expect(texts(card)).toContain("worker を再開中…");
		const resend = buttonLabelled(card, "送り直す");

		advance(STALE_RESUMING_MS - 10);
		const early = await press(desk, resend, bob);
		expect(early.ephemerals).toEqual(["この判断は送り直しを待っていません"]);
		expect(calls).toEqual([]);
		expect(store.find(recorded.id)?.resume).toBe("resuming");

		advance(10);
		const resent = await press(desk, resend, bob);
		expect(resent.posts).toEqual([]);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("- 回答者: alice-gh");
		expect(store.find(recorded.id)?.resume).toBe("resumed");
		expect(buttons(resent.card as CardElement)).toEqual([]);
	});

	it("送り直しで取り直した判断は、そこから 10 分は二度目の「送り直す」を受けない", async () => {
		const { desk, store, advance } = setup();
		const recorded = await asked(desk);
		store.decide({
			id: recorded.id,
			answer: { kind: "option", optionId: "keep" },
			decidedBy: alice,
		});
		advance(STALE_RESUMING_MS);
		expect(store.claimResume(recorded.id)?.resume).toBe("resuming");
		expect(store.claimResume(recorded.id)).toBeNull();
		advance(STALE_RESUMING_MS);
		expect(store.claimResume(recorded.id)?.resume).toBe("resuming");
	});

	it("送り直しを待っていない判断の「送り直す」は何もしない", async () => {
		const { desk, calls, failComment } = setup();
		const recorded = await asked(desk);
		failComment.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "並べて残す"),
			alice,
		);
		const resend = buttonLabelled(failed.card as CardElement, "送り直す");
		await press(desk, resend, alice);
		const again = await press(desk, resend, bob);
		expect(again.ephemerals).toEqual(["この判断は送り直しを待っていません"]);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
	});

	it("未登録の人の「送り直す」は断る", async () => {
		const { desk, calls, failComment } = setup();
		const recorded = await asked(desk);
		failComment.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "ja"), "並べて残す"),
			alice,
		);
		const result = await press(
			desk,
			buttonLabelled(failed.card as CardElement, "送り直す"),
			mallory,
		);
		expect(result.ephemerals).toHaveLength(1);
		expect(methods(calls)).toEqual(["commentOnIssue"]);
	});
});

describe("request の answer での判断への回答", () => {
	/** `request` offering `answer` on `desk`; only `answer` is called, so what the other operations need is stubbed. */
	function requestOn(desk: DecisionDesk) {
		return requestTool({
			store: new ThreadStore(threadDatabase(), undefined, () => "ja"),
			github: fakeGitHubOperations().github,
			users: fakeUsers(),
			events: fakeMetrics().eventLog,
			schedule: async () => {},
			runs: { activeOn: async () => [] },
			ledger: { list: async () => [] } as unknown as ReferenceLedger,
			links: { find: async () => null, unlink: async () => {} },
			decisions: desk,
			repo: "omni-stove/agent",
			...OPEN_DEPS,
			questions: null,
			blocked: null,
			unfiled: null,
			unasked: null,
		});
	}
	function tool(desk: DecisionDesk) {
		const request = requestOn(desk);
		return {
			run: (input: RequestAnswerInput, at: ToolContext) =>
				request.run(
					{ operation: "answer", ...input },
					at,
				) as Promise<AnswerDecisionOutput>,
		};
	}
	const context = (user = alice, locale: Locale = "ja") =>
		({
			threadId: "slack:C1:1.0",
			user,
			locale,
			timeZone: "Asia/Tokyo",
		}) as unknown as ToolContext;

	it("request の operation に answer を出し、回答の4つのフィールドを入力に持つ", () => {
		const { desk } = setup();
		const [definition] = new ToolRegistry()
			.register(requestOn(desk))
			.definitions();
		const schema = definition?.input_schema as {
			properties: Record<string, { enum?: string[] }>;
		};
		expect(definition?.name).toBe("request");
		expect(schema.properties.operation?.enum).toContain("answer");
		expect(Object.keys(schema.properties)).toEqual(
			expect.arrayContaining([
				"question_id",
				"decision_id",
				"option_id",
				"custom_text",
			]),
		);
	});

	it("開いている判断が無ければ、decision_id の回答を断る", async () => {
		const { desk, calls } = setup();
		const run = tool(desk).run(
			{ decision_id: 1, option_id: "keep" },
			context(),
		);
		await expect(run).rejects.toThrow("open_decisions は空です");
		await expect(postedRejection(run)).resolves.toBeNull();
		expect(calls).toEqual([]);
	});

	it("自由入力を記録して再開し、記録したものを返す", async () => {
		const { desk, store, calls } = setup();
		const recorded = await asked(desk);
		const output = await tool(desk).run(
			{
				question_id: null,
				decision_id: recorded.id,
				option_id: null,
				custom_text: "  両方残して、古い方は来月消す ",
			},
			context(),
		);
		expect(output).toEqual({
			reply: "「両方残して、古い方は来月消す」と記録し、worker を再開",
			recorded: "両方残して、古い方は来月消す",
			done: "relabel",
			error: null,
		});
		expect(store.find(recorded.id)?.answer).toMatchObject({
			optionId: null,
			text: "両方残して、古い方は来月消す",
			decidedBy: alice,
		});
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("- 回答（自由入力）: 両方残して、古い方は来月消す");
	});

	it("選択肢での回答は説明付きで返す", async () => {
		const { desk } = setup();
		const recorded = await asked(desk);
		const output = await tool(desk).run(
			{
				question_id: null,
				decision_id: recorded.id,
				option_id: "keep",
				custom_text: null,
			},
			context(),
		);
		expect(output.recorded).toBe("並べて残す（設定から隠す）");
	});

	it("GitHub への書き込みに失敗したら理由を返す", async () => {
		const { desk, failComment } = setup();
		const recorded = await asked(desk);
		failComment.push(forbidden());
		const output = await tool(desk).run(
			{
				question_id: null,
				decision_id: recorded.id,
				option_id: "keep",
				custom_text: null,
			},
			context(),
		);
		expect(output).toEqual({
			reply: `「並べて残す（設定から隠す）」と記録しましたが、GitHub に書けませんでした: ${forbidden().reason}`,
			recorded: "並べて残す（設定から隠す）",
			done: null,
			error: forbidden().reason,
		});
	});

	it.each([
		["両方指定", { option_id: "keep", custom_text: "x" }, /どちらか一方/],
		["両方 null", { option_id: null, custom_text: " " }, /どちらか一方/],
		["知らない選択肢", { option_id: "other", custom_text: null }, /other/],
	])("%s は断る", async (_, fields, message) => {
		const { desk, calls } = setup();
		const recorded = await asked(desk);
		await expect(
			tool(desk).run(
				{ question_id: null, decision_id: recorded.id, ...fields },
				context(),
			),
		).rejects.toThrow(message);
		expect(calls).toEqual([]);
	});

	it("知らない選択肢での回答は、理由をモデルに返す", async () => {
		const { desk } = setup();
		const recorded = await asked(desk);
		const run = tool(desk).run(
			{
				question_id: null,
				decision_id: recorded.id,
				option_id: "other",
				custom_text: null,
			},
			context(),
		);
		await expect(postedRejection(run)).resolves.toBeNull();
	});

	it("未登録の人の回答と、決まった判断への回答は断り、理由をそのまま投稿する", async () => {
		const { desk } = setup();
		const recorded = await asked(desk);
		// Another open decision keeps `answer` taking decision ids once this one is decided.
		await asked(desk, workerResult({ issue: 44 }, "101"), {
			...child,
			issueNumber: 44,
		});
		const input = {
			question_id: null,
			decision_id: recorded.id,
			option_id: "keep",
			custom_text: null,
		};
		await expect(
			postedRejection(tool(desk).run(input, context(mallory))),
		).resolves.toMatch(/登録されていない/);
		await tool(desk).run(input, context());
		await expect(
			postedRejection(tool(desk).run(input, context(bob))),
		).resolves.toMatch(/もう決まっています/);
	});

	it("英語のスレッドでは、記録したものと結果を英語で返す", async () => {
		const { desk } = setup("en");
		const recorded = await asked(desk);
		await asked(desk, workerResult({ issue: 44 }, "101"), {
			...child,
			issueNumber: 44,
		});
		const input = {
			question_id: null,
			decision_id: recorded.id,
			option_id: "keep",
			custom_text: null,
		};
		await expect(tool(desk).run(input, context(mallory, "en"))).rejects.toThrow(
			"This person isn't registered, so their answer can't be recorded",
		);
		expect(await tool(desk).run(input, context(alice, "en"))).toEqual({
			reply: 'Recorded "並べて残す (設定から隠す)" and resumed the worker',
			recorded: "並べて残す (設定から隠す)",
			done: "relabel",
			error: null,
		});
		await expect(tool(desk).run(input, context(bob, "en"))).rejects.toThrow(
			"This decision has already been made (並べて残す (設定から隠す))",
		);
	});

	it("英語のスレッドで GitHub に書けなければ、理由を英語の文に添えて返す", async () => {
		const { desk, failComment } = setup("en");
		const recorded = await asked(desk);
		failComment.push(
			new GitHubError(
				"comment on #7",
				"Couldn't comment on #7: the agent's GitHub App lacks the permission",
				403,
				"POST /repos/omni-stove/agent/issues/7/comments → 403",
			),
		);
		const output = await tool(desk).run(
			{
				question_id: null,
				decision_id: recorded.id,
				option_id: null,
				custom_text: "Keep both",
			},
			context(alice, "en"),
		);
		expect(output.reply).toBe(
			`Recorded "Keep both", but couldn't write it to GitHub: Couldn't comment on #7: the agent's GitHub App lacks the permission`,
		);
	});
});

describe("DecisionStore", () => {
	it("推奨の無い判断は任せられない", async () => {
		const { desk, store } = setup();
		const { recommended: _, ...withoutRecommendation } = decision;
		const recorded = await asked(
			desk,
			workerResult({ needs_decision: withoutRecommendation }),
		);
		expect(() =>
			store.decide({
				id: recorded.id,
				answer: { kind: "delegated" },
				decidedBy: alice,
			}),
		).toThrow(/推奨案が無い/);
	});

	it("リマインダーの回数を数え、カードのメッセージを覚える", async () => {
		const { desk, store } = setup();
		const recorded = await asked(desk);
		store.rememberCard(recorded.id, "1.1");
		expect(store.noteReminder(recorded.id)).toMatchObject({
			remindersSent: 1,
			cardMessageId: "1.1",
		});
	});

	it("未回答の判断を古い順に返す", async () => {
		const { desk, store } = setup();
		const first = await asked(desk);
		const second = await asked(desk, workerResult({ issue: 44 }, "101"), {
			...child,
			issueNumber: 44,
		});
		store.decide({
			id: first.id,
			answer: { kind: "option", optionId: "keep" },
			decidedBy: alice,
		});
		expect(store.open().map((open) => open.id)).toEqual([second.id]);
	});

	it("worker を起動したラベルは、後から届いた古い run の result で上書きしない", () => {
		const { store } = setup();
		const note = (runId: string, label: string) =>
			store.noteWorkerLabel({
				repo: "omni-stove/agent",
				issueNumber: 43,
				runId,
				label,
			});
		expect(store.workerLabel("omni-stove/agent", 43)).toBe(null);
		note("100", "implementation");
		note("1000", "agent-implement");
		note("999", "bug");
		expect(store.workerLabel("omni-stove/agent", 43)).toBe("agent-implement");
		expect(store.workerLabel("omni-stove/agent", 44)).toBe(null);
		expect(() => note("abc", "bug")).toThrow(/数字ではありません/);
		expect(() => note("1001", " ")).toThrow(/ラベルが空です/);
	});
});

describe("英語のスレッド", () => {
	it("worker の判断のカードを英語の文言で出し、理由と選択肢はそのまま出す", async () => {
		const { desk } = setup("en");
		const recorded = await asked(desk);
		const card = decisionCard(recorded, "en");
		expect(card.title).toBeUndefined();
		expect(card.children[0]).toMatchObject({ type: "link", label: "PR #7" });
		expect(buttons(card).map((button) => button.label)).toEqual([
			"置き換える (recommended)",
			"並べて残す",
			"Let the agent decide",
		]);
		expect(texts(card)).toContain(`🤔 ${decision.reason}`);
		expect(texts(card)).toContain("Other ideas: reply in the thread");
		const strip = (drawn: CardElement) =>
			buttons(drawn).map(({ id, value }) => ({ id, value }));
		expect(strip(card)).toEqual(strip(decisionCard(recorded, "ja")));
	});

	it("決まった判断と、その後の GitHub への引き渡しを英語で書く", async () => {
		const { desk, store } = setup("en");
		const recorded = await asked(desk);
		const resuming = store.decide({
			id: recorded.id,
			answer: { kind: "delegated" },
			decidedBy: alice,
		});
		expect(texts(decisionCard(resuming, "en"))).toEqual(
			expect.arrayContaining([
				"✅ 置き換える (<@U1>, left to the agent)",
				"Resuming the worker",
			]),
		);
		const other = await asked(desk, workerResult({ pr: undefined }, "101"));
		const result = await press(
			desk,
			buttonLabelled(decisionCard(other, "en"), "並べて残す"),
			bob,
			"en",
		);
		expect(texts(result.card as CardElement)).toEqual(
			expect.arrayContaining(["✅ 並べて残す (<@U2>)", "Resumed the worker"]),
		);
	});

	it("CI Gate の判断の理由と選択肢を英語で記録し、選択肢の ID は変えない", async () => {
		const { desk, store, calls } = setup("en");
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await asked(desk, ciGateResult());
		expect(store.find(recorded.id)).toMatchObject({
			reason: "The autofix ran as often as allowed and couldn't fix it",
			options: [
				{
					id: "retry",
					label: "Retry",
					description: "Put the worker's label back so the worker fixes the PR",
				},
				{
					id: "take-over",
					label: "Take it over",
					description: "Remove the worker's label and fix it by hand",
				},
			],
		});
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "en"), "Take it over"),
			alice,
			"en",
		);
		expect(texts(result.card as CardElement)).toContain(
			"Removed the worker label implementation from Issue #43. Continue by hand",
		);
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain(DECISION_HEADING);
		expect(body).toContain("worker は再開しません");
	});

	it("何も変更しなかった run の判断を英語で記録し、閉じたことを英語で書く", async () => {
		const { desk, issues } = setup("en");
		issues.set("omni-stove/agent#43", {
			state: "open",
			closeReason: null,
			labels: ["implementation"],
		});
		const recorded = await askedFromEvent(
			desk,
			noChange("The screen was already there"),
		);
		expect(recorded.reason).toBe(
			"The worker changed nothing, so there is no PR. Close it?\n\nThe worker's explanation: The screen was already there",
		);
		expect(recorded.options).toEqual([
			{
				id: "close",
				label: "Close the issue",
				description: "Nothing is left to do",
			},
		]);
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded, "en"), "Close the issue"),
			alice,
			"en",
		);
		expect(texts(result.card as CardElement)).toContain("Closed Issue #43");
	});

	it.each([
		["conflict", "Conflicts with its base and can't be merged as it is"],
		["fix_gave_up", "Further autofixes didn't fix CI or the review comments"],
	] as const)(
		"CI Gate が止めた PR（%s）の判断を英語で記録する",
		async (stall, reason) => {
			const { desk } = setup("en");
			await desk.ask(child, workerResult({ needs_decision: undefined }));
			const recorded = await askedFromEvent(desk, stalled(stall));
			expect(recorded.reason).toBe(reason);
			const choices = recorded.options.map(({ id, label }) => ({ id, label }));
			expect(choices).toEqual([
				{ id: "refix", label: "Redo the fix" },
				{ id: "take-over", label: "Take it over" },
			]);
		},
	);

	it("修正を頼めなければ、送り直しを英語で促し、fix-request.yml への依頼は日本語のままにする", async () => {
		const { desk, store, calls, github, run } = setup("en");
		const flaky = new DecisionDesk({
			decisions: store,
			requests: new ThreadStore(run, undefined, () => "ja"),
			users: fakeUsers(),
			events: fakeMetrics().eventLog,
			threadId: THREAD_ID,
			locale: () => "en",
			github: {
				...github,
				async requestFix() {
					throw forbidden();
				},
			},
		});
		await desk.ask(child, workerResult({ needs_decision: undefined }));
		const recorded = await askedFromEvent(desk, stalled());
		await flaky.answer({
			decisionId: recorded.id,
			answer: { kind: "option", optionId: "refix" },
			user: alice,
		});
		const card = decisionCard(store.find(recorded.id) ?? recorded, "en");
		expect(texts(card)).toContain(
			"Couldn't write the decision to GitHub or rerun the autofix. Resend it",
		);
		expect(buttons(card).map((button) => button.label)).toEqual(["Resend"]);
		const resent = await desk.resend({ decisionId: recorded.id, user: alice });
		expect(resent.kind).toBe("resumed");
		expect(calls.at(-1)).toEqual({
			method: "requestFix",
			input: {
				repo: "omni-stove/agent",
				pull: 7,
				request:
					"base とのコンフリクトがあれば解消し、CI の失敗と未解決のレビュー指摘が残っていれば直す。",
			},
		});
	});

	it("押した人にだけ伝えることを英語で書く", async () => {
		const { desk, failComment } = setup("en");
		const card = decisionCard(await asked(desk), "en");
		const unregistered = await press(
			desk,
			buttonLabelled(card, "並べて残す"),
			mallory,
			"en",
		);
		expect(unregistered.ephemerals).toEqual([
			"You can't answer because you aren't registered. Tell the agent your GitHub username in the thread to link it",
		]);
		await press(desk, buttonLabelled(card, "並べて残す"), alice, "en");
		const again = await press(
			desk,
			buttonLabelled(card, "並べて残す"),
			bob,
			"en",
		);
		expect(again.ephemerals).toEqual(["This decision has already been made"]);

		const other = await asked(desk, workerResult({}, "101"));
		failComment.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(decisionCard(other, "en"), "並べて残す"),
			alice,
			"en",
		);
		const resend = buttonLabelled(failed.card as CardElement, "Resend");
		await press(desk, resend, alice, "en");
		const stale = await press(desk, resend, bob, "en");
		expect(stale.ephemerals).toEqual([
			"This decision isn't waiting to be resent",
		]);
	});

	it("聞けない判断と記録できない回答の理由を英語で書く", async () => {
		const { desk, store, issues } = setup("en");
		issues.set("omni-stove/agent#43", {
			state: "open",
			closeReason: null,
			labels: [],
		});
		const reasonOf = (outcome: { kind: string; reason?: string }) =>
			outcome.kind === "rejected" ? outcome.reason : outcome.kind;
		expect(reasonOf(await desk.ask(child, ciGateResult()))).toBe(
			"The autofix couldn't fix PR #7: https://github.com/omni-stove/agent/pull/7",
		);
		expect(reasonOf(await desk.askFromEvent(child, stalled()))).toBe(
			"CI Gate stopped PR #7 unfixed: https://github.com/omni-stove/agent/pull/7",
		);
		expect(
			reasonOf(
				await desk.askFromEvent(
					child,
					noChange("The screen was already there"),
				),
			),
		).toBe(
			"#43: the worker changed nothing (no PR): https://github.com/omni-stove/agent/issues/43\nThe worker's explanation: The screen was already there",
		);
		expect(
			reasonOf(
				await desk.ask(
					child,
					workerResult({
						needs_decision: { ...decision, recommended: "other" },
					}),
				),
			),
		).toBe(
			"Couldn't take the decision issue-worker asked for on #43 (The decision's recommended option other isn't one of its options): https://github.com/omni-stove/agent/actions/runs/100",
		);

		const { recommended: _, ...withoutRecommendation } = decision;
		const recorded = await asked(
			desk,
			workerResult({ needs_decision: withoutRecommendation }, "102"),
		);
		const reasons = await Promise.all(
			[
				{ kind: "delegated" } as const,
				{ kind: "option", optionId: "remove" } as const,
				{ kind: "text", text: " " } as const,
			].map(async (answer) =>
				reasonOf(
					await desk.answer({ decisionId: recorded.id, answer, user: alice }),
				),
			),
		);
		expect(reasons).toEqual([
			"This decision has no recommended option, so it can't be left to the agent. Choose one of the options",
			"This decision has no option remove (options: replace, keep)",
			"The free-form answer is empty",
		]);
		expect(
			reasonOf(
				await desk.answer({
					decisionId: 999,
					answer: { kind: "delegated" },
					user: alice,
				}),
			),
		).toBe("This decision isn't in this thread");
		expect(() =>
			store.noteWorkerLabel({
				repo: "omni-stove/agent",
				issueNumber: 43,
				runId: "abc",
				label: "bug",
			}),
		).toThrow("Run ID abc isn't a number");
	});
});
