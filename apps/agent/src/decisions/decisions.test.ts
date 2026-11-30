import type { CardElement } from "chat";
import { describe, expect, it } from "vitest";
import type { AgentNotify } from "../notify/types";
import { ThreadStore } from "../questions/store";
import {
	alice,
	bob,
	fakeGitHubOperations,
	fakeUsers,
	forbidden,
	insertRequest,
	mallory,
	threadDatabase,
} from "../questions/thread.test-helper";
import { ToolRegistry } from "../tools";
import type {
	ChatUser,
	GitHubOperations,
	IssueThreadLink,
	NeedsDecision,
	ToolContext,
} from "../types";
import { type DecisionActionEvent, handleDecisionAction } from "./actions";
import { answerDecisionTool } from "./answer-decision-tool";
import { decisionCard, parseDecisionAction } from "./card";
import { DECISION_HEADING } from "./comment";
import { DecisionDesk } from "./desk";
import { DecisionStore } from "./store";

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

const decision: NeedsDecision = {
	reason: "既存の通知設定画面と新しい画面のどちらを残しますか？",
	options: [
		{ id: "replace", label: "置き換える", description: "古い画面を消す" },
		{ id: "keep", label: "並べて残す", description: "設定から隠す" },
	],
	recommended: "replace",
	resume_label: "implementation",
};

const child: IssueThreadLink = {
	repo: "omni-stove/agent",
	issueNumber: 43,
	threadId: "slack:C1:1.0",
	parentIssueNumber: 42,
	kind: "child",
};

function notification(overrides: Partial<AgentNotify> = {}): AgentNotify {
	return {
		repo: "omni-stove/agent",
		issue: 43,
		pr: 7,
		event: "run_finished",
		workflow: "issue-worker",
		run_id: "100",
		run_url: "https://github.com/omni-stove/agent/actions/runs/100",
		conclusion: "success",
		needs_decision: decision,
		...overrides,
	};
}

/**
 * A desk over a fresh thread database with a request on parent issue #42. `failLabels` makes the next
 * `addLabels` calls throw (one per entry, popped in order).
 */
function setup() {
	const run = threadDatabase();
	let now = 1000;
	const clock = () => now++;
	const store = new DecisionStore(run, clock);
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
	const desk = new DecisionDesk({
		decisions: store,
		requests: new ThreadStore(run, clock),
		users: fakeUsers(),
		github,
	});
	const requestId = insertRequest(run, "filed");
	return { run, store, desk, requestId, failLabels, ...fake };
}

function asked(desk: DecisionDesk, overrides: Partial<AgentNotify> = {}) {
	const outcome = desk.ask(child, notification(overrides));
	if (outcome.kind !== "asked") {
		throw new Error(`expected the ask to be recorded, got ${outcome.kind}`);
	}
	return outcome.decision;
}

/** Presses `button` as `user` through the Chat SDK handler, and records what it did to the thread. */
async function press(desk: DecisionDesk, button: CardButton, user: ChatUser) {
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
	const handled = await handleDecisionAction(event, (payload, presser) =>
		desk.press(payload, presser),
	);
	return { handled, edits, ephemerals, posts, card: edits.at(-1) };
}

function methods(calls: { method: string }[]) {
	return calls.map((call) => call.method);
}

describe("needs_decision を受ける", () => {
	it("理由と選択肢を記録し、選択肢・任せるのボタン付きのカードを返す", () => {
		const { desk, store, requestId } = setup();
		const recorded = asked(desk);
		expect(recorded).toMatchObject({
			requestId,
			repo: "omni-stove/agent",
			issueNumber: 43,
			prNumber: 7,
			runId: "100",
			reason: decision.reason,
			recommended: "replace",
			resumeLabel: "implementation",
			resume: "pending",
			answer: null,
		});
		expect(store.open().map((open) => open.id)).toEqual([recorded.id]);

		const card = decisionCard(recorded);
		expect(buttons(card).map((button) => button.label)).toEqual([
			"置き換える（推奨）",
			"並べて残す",
			"任せる",
		]);
		expect(texts(card)).toContain(`🤔 ${decision.reason}`);
		expect(texts(card)).toContain(
			"対象: PR #7 https://github.com/omni-stove/agent/pull/7",
		);
		const ids = buttons(card).map((button) => button.id);
		expect(new Set(ids).size).toBe(ids.length);
		const keep = buttonLabelled(card, "並べて残す");
		expect(parseDecisionAction(keep.id, keep.value)).toEqual({
			kind: "option",
			decision: recorded.id,
			option: "keep",
		});
	});

	it("推奨が無ければ「任せる」を出さない", () => {
		const { desk } = setup();
		const { recommended: _, ...withoutRecommendation } = decision;
		const recorded = asked(desk, { needs_decision: withoutRecommendation });
		expect(buttons(decisionCard(recorded)).map((b) => b.label)).toEqual([
			"置き換える",
			"並べて残す",
		]);
	});

	it("同じ run の通知が2度届いても、カードを出した後なら出し直さない", () => {
		const { desk } = setup();
		const first = asked(desk);
		expect(desk.ask(child, notification())).toEqual({
			kind: "asked",
			decision: first,
		});
		desk.rememberCard(first.id, "1.1");
		expect(desk.ask(child, notification())).toMatchObject({
			kind: "duplicate",
			decision: { id: first.id, cardMessageId: "1.1" },
		});
	});

	it("needs_decision の無い通知と、スレッドに無い依頼の通知は記録しない", () => {
		const { desk, store } = setup();
		const { needs_decision: _, ...plain } = notification();
		expect(desk.ask(child, plain).kind).toBe("ignored");
		expect(
			desk.ask({ ...child, parentIssueNumber: 99 }, notification()).kind,
		).toBe("ignored");
		expect(store.open()).toEqual([]);
	});

	it("推奨が選択肢に無い問いは、理由を付けて断る", () => {
		const { desk, store } = setup();
		const outcome = desk.ask(
			child,
			notification({ needs_decision: { ...decision, recommended: "other" } }),
		);
		expect(outcome).toMatchObject({ kind: "rejected" });
		expect(outcome.kind === "rejected" && outcome.reason).toMatch(
			/推奨案 other が選択肢にありません/,
		);
		expect(store.open()).toEqual([]);
	});
});

describe("カードのボタン", () => {
	it("登録者が選択肢を押すと、PR に決めたことをコメントし、Issue のラベルを外して付け直す", async () => {
		const { desk, calls, store } = setup();
		const recorded = asked(desk);
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded), "並べて残す"),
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
			commentUrl:
				"https://github.com/omni-stove/agent/issues/7#issuecomment-1",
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
		expect(texts(card)).toContain(
			"決めたことを PR #7 に書き、worker を再開しました",
		);
	});

	it("PR が無ければ Issue にコメントする", async () => {
		const { desk, calls } = setup();
		const recorded = asked(desk, { pr: undefined });
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded), "置き換える（推奨）"),
			alice,
		);
		expect(calls[0]?.input).toMatchObject({ issue: 43 });
		expect(texts(result.card as CardElement)).toContain(
			"決めたことを Issue #43 に書き、worker を再開しました",
		);
	});

	it("「任せる」は推奨案を選んだものとして記録する", async () => {
		const { desk, store, calls } = setup();
		const recorded = asked(desk);
		await press(desk, buttonLabelled(decisionCard(recorded), "任せる"), bob);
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
		const recorded = asked(desk);
		const result = await press(
			desk,
			buttonLabelled(decisionCard(recorded), "並べて残す"),
			mallory,
		);
		expect(result.ephemerals).toEqual([
			"登録されていないため回答できません。登録済みの人に、agent への登録を頼んでください",
		]);
		expect(result.edits).toEqual([]);
		expect(calls).toEqual([]);
		expect(store.find(recorded.id)?.answer).toBe(null);
	});

	it("決まった後に押されたボタンは、押した人にだけ決まっていることを伝える", async () => {
		const { desk, calls } = setup();
		const card = decisionCard(asked(desk));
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
		const card = decisionCard(asked(desk));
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
		const recorded = asked(desk);
		failComment.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(decisionCard(recorded), "並べて残す"),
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
		const recorded = asked(desk);
		failLabels.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(decisionCard(recorded), "並べて残す"),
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

	it("送り直しを待っていない判断の「送り直す」は何もしない", async () => {
		const { desk, calls, failComment } = setup();
		const recorded = asked(desk);
		failComment.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(decisionCard(recorded), "並べて残す"),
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
		const recorded = asked(desk);
		failComment.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(decisionCard(recorded), "並べて残す"),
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

describe("answer_decision", () => {
	function tool(desk: DecisionDesk) {
		return answerDecisionTool((input) => desk.answer(input));
	}
	const context = (user = alice) =>
		({ threadId: "slack:C1:1.0", user }) as unknown as ToolContext;

	it("strict な tool として登録できる", () => {
		const { desk } = setup();
		const [definition] = new ToolRegistry().register(tool(desk)).definitions();
		expect(definition).toMatchObject({
			name: "answer_decision",
			strict: true,
			input_schema: {
				required: ["decision_id", "option_id", "custom_text"],
				additionalProperties: false,
			},
		});
	});

	it("自由入力を記録して再開し、記録したものを返す", async () => {
		const { desk, store, calls } = setup();
		const recorded = asked(desk);
		const output = await tool(desk).run(
			{
				decision_id: recorded.id,
				option_id: null,
				custom_text: "  両方残して、古い方は来月消す ",
			},
			context(),
		);
		expect(output).toEqual({
			recorded: "両方残して、古い方は来月消す",
			resumed: true,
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
		const recorded = asked(desk);
		const output = await tool(desk).run(
			{ decision_id: recorded.id, option_id: "keep", custom_text: null },
			context(),
		);
		expect(output.recorded).toBe("並べて残す（設定から隠す）");
	});

	it("GitHub への書き込みに失敗したら理由を返す", async () => {
		const { desk, failComment } = setup();
		const recorded = asked(desk);
		failComment.push(forbidden());
		const output = await tool(desk).run(
			{ decision_id: recorded.id, option_id: "keep", custom_text: null },
			context(),
		);
		expect(output).toEqual({
			recorded: "並べて残す（設定から隠す）",
			resumed: false,
			error: forbidden().reason,
		});
	});

	it.each([
		["両方指定", { option_id: "keep", custom_text: "x" }, /どちらか一方/],
		["両方 null", { option_id: null, custom_text: " " }, /どちらか一方/],
		["知らない選択肢", { option_id: "other", custom_text: null }, /other/],
	])("%s は断る", async (_, fields, message) => {
		const { desk, calls } = setup();
		const recorded = asked(desk);
		await expect(
			tool(desk).run({ decision_id: recorded.id, ...fields }, context()),
		).rejects.toThrow(message);
		expect(calls).toEqual([]);
	});

	it("未登録の人の回答と、決まった判断への回答は断る", async () => {
		const { desk } = setup();
		const recorded = asked(desk);
		const input = {
			decision_id: recorded.id,
			option_id: "keep",
			custom_text: null,
		};
		await expect(tool(desk).run(input, context(mallory))).rejects.toThrow(
			/登録されていない/,
		);
		await tool(desk).run(input, context());
		await expect(tool(desk).run(input, context(bob))).rejects.toThrow(
			/もう決まっています/,
		);
	});
});

describe("DecisionStore", () => {
	it("推奨の無い判断は任せられない", () => {
		const { desk, store } = setup();
		const { recommended: _, ...withoutRecommendation } = decision;
		const recorded = asked(desk, { needs_decision: withoutRecommendation });
		expect(() =>
			store.decide({
				id: recorded.id,
				answer: { kind: "delegated" },
				decidedBy: alice,
			}),
		).toThrow(/推奨案が無い/);
	});

	it("リマインダーの回数を数え、カードのメッセージを覚える", () => {
		const { desk, store } = setup();
		const recorded = asked(desk);
		store.rememberCard(recorded.id, "1.1");
		expect(store.noteReminder(recorded.id)).toMatchObject({
			remindersSent: 1,
			cardMessageId: "1.1",
		});
	});

	it("未回答の判断を古い順に返す", () => {
		const { desk, store } = setup();
		const first = asked(desk);
		const second = asked(desk, { run_id: "101", issue: 44 });
		store.decide({
			id: first.id,
			answer: { kind: "option", optionId: "keep" },
			decidedBy: alice,
		});
		expect(store.open().map((open) => open.id)).toEqual([second.id]);
	});
});
