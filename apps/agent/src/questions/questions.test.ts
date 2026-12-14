import type { CardElement } from "chat";
import { describe, expect, it } from "vitest";
import type { Locale } from "../i18n/locale";
import type { ChatUser, QuestionAnswer } from "../types";
import { handleQuestionAction, type QuestionActionEvent } from "./actions";
import { parseQuestionAction, questionCard } from "./card";
import type { QuestionDesk } from "./desk";
import {
	alice,
	bob,
	deskWithQuestions,
	forbidden,
	mallory,
	THREAD_ID,
	twoQuestions,
} from "./thread.test-helper";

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

function buttonLabelled(card: CardElement, label: string, nth = 0) {
	const matching = buttons(card).filter((button) => button.label === label);
	const button = matching[nth];
	if (button === undefined) {
		throw new Error(`no button ${label} (#${nth}) on the card`);
	}
	return button;
}

/**
 * Presses `button` as `user` through the Chat SDK handler in a thread of `locale`, and records what it did to
 * the thread.
 */
async function press(
	desk: QuestionDesk,
	button: CardButton,
	user: ChatUser,
	locale: Locale = "ja",
) {
	const edits: CardElement[] = [];
	const ephemerals: string[] = [];
	const posts: string[] = [];
	const event: QuestionActionEvent = {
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
	const handled = await handleQuestionAction(
		event,
		(payload, presser) => desk.press(payload, presser),
		locale,
	);
	return { handled, edits, ephemerals, posts, card: edits.at(-1) };
}

function methods(calls: { method: string }[]) {
	return calls.map((call) => call.method);
}

describe("質問カード", () => {
	it("質問2つの計画から、選択肢・任せる・残りは全部任せるのボタン付きのカードができる", async () => {
		const { asked } = await deskWithQuestions();
		const card = questionCard(asked.request, asked.questions, "ja");
		expect(buttons(card).map((button) => button.label)).toEqual([
			"置き換える（推奨）",
			"並べて残す",
			"任せる",
			"メール",
			"Slack（推奨）",
			"任せる",
			"残りは全部任せる",
		]);
		expect(texts(card)).toContain("※ 別案はスレッドに返信");
		const ids = buttons(card).map((button) => button.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("ボタンの値に質問 ID と選択肢 ID が入る", async () => {
		const { asked, requestId } = await deskWithQuestions();
		const card = questionCard(asked.request, asked.questions, "ja");
		const keep = buttonLabelled(card, "並べて残す");
		expect(parseQuestionAction(keep.id, keep.value)).toEqual({
			kind: "option",
			request: requestId,
			question: "screen",
			option: "keep",
		});
		const delegate = buttonLabelled(card, "任せる", 1);
		expect(parseQuestionAction(delegate.id, delegate.value)).toEqual({
			kind: "delegate",
			request: requestId,
			question: "channel",
		});
	});

	it("質問カードのものでないボタンや壊れた値は扱わない", () => {
		expect(parseQuestionAction("other", '{"kind":"resend","request":1}')).toBe(
			null,
		);
		expect(parseQuestionAction("question:rest", "not json")).toBe(null);
		expect(parseQuestionAction("question:rest", '{"kind":"rest"}')).toBe(null);
		expect(
			parseQuestionAction("question:0:0", '{"kind":"option","request":1}'),
		).toBe(null);
		expect(parseQuestionAction("question:rest", undefined)).toBe(null);
	});
});

describe("ボタンでの回答", () => {
	it("2回押すと、親 Issue へのコメントと planning の付け直しが1回ずつ要求される", async () => {
		const { desk, asked, calls, store, requestId } = await deskWithQuestions();
		const first = await press(
			desk,
			buttonLabelled(
				questionCard(asked.request, asked.questions, "ja"),
				"並べて残す",
			),
			alice,
		);
		expect(first.handled).toBe(true);
		expect(calls).toEqual([]);
		if (first.card === undefined) {
			throw new Error("the card was not redrawn");
		}
		expect(texts(first.card)).toContain("✅ 並べて残す（<@U1>）");
		expect(buttons(first.card).map((button) => button.label)).toEqual([
			"メール",
			"Slack（推奨）",
			"任せる",
			"残りは全部任せる",
		]);

		const second = await press(desk, buttonLabelled(first.card, "メール"), bob);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		expect(calls[0]?.input).toMatchObject({
			repo: "omni-stove/agent",
			issue: 42,
		});
		expect(calls[1]?.input).toMatchObject({ issue: 42, label: "planning" });
		expect(calls[2]?.input).toMatchObject({ issue: 42, labels: ["planning"] });
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("既存の通知設定画面はどうしますか？");
		expect(body).toContain("選んだもの: 並べて残す（`keep`）");
		expect(body).toContain("回答者: alice-gh");
		expect(body).toContain("選んだもの: メール（`email`）");
		expect(body).toContain("回答者: bob-gh");
		expect(body).not.toContain("@");
		expect(store.request(requestId)?.status).toBe("planning");
		if (second.card === undefined) {
			throw new Error("the card was not redrawn");
		}
		expect(buttons(second.card)).toEqual([]);
		expect(texts(second.card)).toContain(
			"回答を親 Issue に書き、計画し直し中…",
		);
	});

	it("「任せる」は推奨案を選んだ扱いにし、agent に任せたと残す", async () => {
		const { desk, asked, store, requestId } = await deskWithQuestions();
		const card = questionCard(asked.request, asked.questions, "ja");
		const { card: redrawn } = await press(
			desk,
			buttonLabelled(card, "任せる", 0),
			alice,
		);
		const [screen] = store.list(requestId);
		expect(screen?.answer).toMatchObject({
			optionId: "replace",
			text: null,
			answeredBy: alice,
			delegated: true,
		});
		expect(redrawn && texts(redrawn)).toContain(
			"✅ 置き換える（<@U1>・agent に任せた）",
		);
	});

	it("「残りは全部任せる」で残りが推奨案になり、コメントは1回だけ", async () => {
		const { desk, asked, calls, store, requestId } = await deskWithQuestions();
		const { card } = await press(
			desk,
			buttonLabelled(
				questionCard(asked.request, asked.questions, "ja"),
				"並べて残す",
			),
			alice,
		);
		if (card === undefined) {
			throw new Error("the card was not redrawn");
		}
		await press(desk, buttonLabelled(card, "残りは全部任せる"), bob);
		const answers = store.list(requestId).map((question) => question.answer);
		expect(answers).toMatchObject([
			{ optionId: "keep", delegated: false, answeredBy: alice },
			{ optionId: "slack", delegated: true, answeredBy: bob },
		]);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("選んだもの: Slack（`slack`）");
		expect(body).toContain("agent に任せたか: 任せた（推奨案を選んだ扱い）");
		expect(body).toContain("agent に任せたか: 任せていない");
	});

	it("最初に「残りは全部任せる」を押すと、全部が推奨案になる", async () => {
		const { desk, asked, calls, store, requestId } = await deskWithQuestions();
		const card = questionCard(asked.request, asked.questions, "ja");
		await press(desk, buttonLabelled(card, "残りは全部任せる"), alice);
		const chosen = store
			.list(requestId)
			.map((question) => question.answer?.optionId);
		expect(chosen).toEqual(["replace", "slack"]);
		expect(methods(calls).filter((m) => m === "commentOnIssue")).toHaveLength(
			1,
		);
	});

	it("未登録の人のボタンは記録されず、本人にだけ伝える", async () => {
		const { desk, asked, calls, store, requestId } = await deskWithQuestions();
		const card = questionCard(asked.request, asked.questions, "ja");
		const result = await press(
			desk,
			buttonLabelled(card, "残りは全部任せる"),
			mallory,
		);
		expect(result.edits).toEqual([]);
		expect(result.ephemerals).toEqual([
			expect.stringContaining("登録されていない"),
		]);
		expect(store.list(requestId).map((q) => q.answer)).toEqual([null, null]);
		expect(calls).toEqual([]);
	});

	it("同時に押された最後の回答でも、コメントは1回だけ", async () => {
		const { desk, asked, calls } = await deskWithQuestions();
		const card = questionCard(asked.request, asked.questions, "ja");
		await press(desk, buttonLabelled(card, "並べて残す"), alice);
		await Promise.all([
			press(desk, buttonLabelled(card, "メール"), alice),
			press(desk, buttonLabelled(card, "Slack（推奨）"), bob),
		]);
		expect(methods(calls).filter((m) => m === "commentOnIssue")).toHaveLength(
			1,
		);
	});

	it("計画し直しの後に古いカードのボタンを押しても記録しない", async () => {
		const { desk, asked, calls, store, requestId } = await deskWithQuestions();
		const card = questionCard(asked.request, asked.questions, "ja");
		await press(desk, buttonLabelled(card, "残りは全部任せる"), alice);
		const before = store.list(requestId);
		const stale = await press(desk, buttonLabelled(card, "並べて残す"), bob);
		expect(stale.ephemerals).toEqual([
			"この依頼はもう回答を受け付けていません",
		]);
		expect(store.list(requestId)).toEqual(before);
		expect(methods(calls).filter((m) => m === "commentOnIssue")).toHaveLength(
			1,
		);
	});

	it("親 Issue に書けなければ理由をスレッドに出し、「送り直す」でやり直せる", async () => {
		const { desk, asked, calls, failComment, store, requestId } =
			await deskWithQuestions();
		failComment.push(forbidden());
		const card = questionCard(asked.request, asked.questions, "ja");
		const failed = await press(
			desk,
			buttonLabelled(card, "残りは全部任せる"),
			alice,
		);
		expect(failed.posts).toEqual([forbidden().reason]);
		expect(methods(calls)).toEqual(["commentOnIssue"]);
		expect(store.request(requestId)?.status).toBe("waiting");
		if (failed.card === undefined) {
			throw new Error("the card was not redrawn");
		}
		const resent = await press(
			desk,
			buttonLabelled(failed.card, "送り直す"),
			bob,
		);
		expect(resent.posts).toEqual([]);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		expect(store.request(requestId)?.status).toBe("planning");
	});

	it("planning の付け直しだけに失敗した回答は、送り直してもコメントを重ねない", async () => {
		const { desk, asked, calls, github, store, requestId } =
			await deskWithQuestions();
		const addLabels = github.addLabels.bind(github);
		let failures = 1;
		github.addLabels = async (input) => {
			await addLabels(input);
			if (failures > 0) {
				failures -= 1;
				throw forbidden();
			}
		};
		const card = questionCard(asked.request, asked.questions, "ja");
		const failed = await press(
			desk,
			buttonLabelled(card, "残りは全部任せる"),
			alice,
		);
		expect(failed.posts).toEqual([forbidden().reason]);
		expect(store.request(requestId)?.status).toBe("waiting");
		if (failed.card === undefined) {
			throw new Error("the card was not redrawn");
		}

		const resent = await press(
			desk,
			buttonLabelled(failed.card, "送り直す"),
			bob,
		);
		expect(resent.posts).toEqual([]);
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
			"removeLabel",
			"addLabels",
		]);
		expect(store.request(requestId)?.status).toBe("planning");
		expect(store.answersCommentUrl(requestId)).toBeNull();
	});

	it("付け直しに失敗した後に答えを変えたら、送り直しで新しい答えのコメントを書く", async () => {
		const { desk, asked, calls, github, store, requestId } =
			await deskWithQuestions();
		const addLabels = github.addLabels.bind(github);
		let failures = 1;
		github.addLabels = async (input) => {
			await addLabels(input);
			if (failures > 0) {
				failures -= 1;
				throw forbidden();
			}
		};
		await press(
			desk,
			buttonLabelled(
				questionCard(asked.request, asked.questions, "ja"),
				"残りは全部任せる",
			),
			alice,
		);
		const changed = await desk.answer({
			requestId,
			choice: {
				questionId: "screen",
				answer: { kind: "option", optionId: "keep" },
			},
			user: bob,
		});
		expect(changed.kind).toBe("replanned");
		expect(methods(calls)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
		const body = (calls[3]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("選んだもの: 並べて残す（`keep`）");
		expect(store.request(requestId)?.status).toBe("planning");
	});

	it("無くなった質問のボタンは本人にだけ理由を伝える", async () => {
		const { desk, asked, store, requestId } = await deskWithQuestions();
		const card = questionCard(asked.request, asked.questions, "ja");
		store.record(requestId, []);
		const result = await press(desk, buttonLabelled(card, "並べて残す"), alice);
		expect(result.ephemerals).toEqual([
			expect.stringContaining("質問 screen はこの依頼にありません"),
		]);
		expect(result.edits).toEqual([]);
	});
});

describe("QuestionDesk.ask", () => {
	it("質問を記録して依頼を回答待ちにする", async () => {
		const { asked } = await deskWithQuestions();
		expect(asked.request.status).toBe("waiting");
		expect(asked.questions.map((question) => question.questionId)).toEqual([
			"screen",
			"channel",
		]);
	});

	it("質問の無い結果は拒む", async () => {
		const { desk, requestId } = await deskWithQuestions();
		await expect(desk.ask(requestId, [])).rejects.toThrow(
			/未決の点がありません/,
		);
	});

	it("回答待ちにしたとき、未回答の質問の件数を question_asked として記録する", async () => {
		const { metrics } = await deskWithQuestions();
		expect(metrics.events).toEqual([
			{
				threadId: THREAD_ID,
				repo: "omni-stove/agent",
				issueNumber: 42,
				kind: "question_asked",
				detail: { questions: 2 },
			},
		]);
	});

	it("同じ結果が届き直しても、回答待ちのままなら二重に記録しない", async () => {
		const { desk, requestId, metrics } = await deskWithQuestions();
		await desk.ask(requestId, twoQuestions);
		expect(metrics.events.map((event) => event.kind)).toEqual([
			"question_asked",
		]);
	});

	it("計画し直しの後に答えた質問が残れば、新しい質問の件数だけを記録する", async () => {
		const { desk, store, requestId, metrics } = await deskWithQuestions();
		await desk.answerWaiting({
			questionId: "screen",
			answer: { kind: "delegated" },
			user: alice,
		});
		await desk.answerWaiting({
			questionId: "channel",
			answer: { kind: "delegated" },
			user: alice,
		});
		expect(store.request(requestId)?.status).toBe("planning");
		await desk.ask(requestId, [
			...twoQuestions,
			{
				id: "timing",
				question: "いつ送りますか？",
				options: [{ id: "now", label: "すぐ", description: "" }],
				recommended: "now",
			},
		]);
		expect(metrics.events.map((event) => event.detail)).toEqual([
			{ questions: 2 },
			{ questions: 1 },
		]);
	});

	it("記録に失敗しても質問は回答待ちになる", async () => {
		const { desk, store, requestId, metrics } = await deskWithQuestions();
		store.transition(requestId, "waiting", "planning");
		metrics.failing = true;
		const asked = await desk.ask(requestId, twoQuestions);
		expect(asked.request.status).toBe("waiting");
	});
});

describe("自由入力の回答", () => {
	it("回答待ちの依頼に、選択肢か自由な文で記録する", async () => {
		const { desk, store, requestId, calls } = await deskWithQuestions();
		const first = await desk.answerWaiting({
			questionId: "screen",
			answer: { kind: "text", text: "  古い画面は\n設定から隠す  " },
			user: alice,
		});
		expect(first.kind).toBe("recorded");
		expect(store.list(requestId)[0]?.answer).toMatchObject({
			optionId: null,
			text: "古い画面は\n設定から隠す",
			delegated: false,
		});
		const second = await desk.answerWaiting({
			questionId: "channel",
			answer: { kind: "option", optionId: "email" },
			user: bob,
		});
		expect(second.kind).toBe("replanned");
		const body = (calls[0]?.input as { body: string } | undefined)?.body;
		expect(body).toContain("回答（自由入力）: 古い画面は\n  設定から隠す");
	});

	it("回答待ちの依頼が無ければ拒む", async () => {
		const { desk } = await deskWithQuestions();
		await desk.answerWaiting({
			questionId: "screen",
			answer: { kind: "delegated" },
			user: alice,
		});
		await desk.answerWaiting({
			questionId: "channel",
			answer: { kind: "delegated" },
			user: alice,
		});
		expect(
			await desk.answerWaiting({
				questionId: "screen",
				answer: { kind: "delegated" },
				user: alice,
			}),
		).toEqual({
			kind: "rejected",
			reason: "このスレッドに回答を待っている質問はありません",
		});
	});

	it("無い質問・無い選択肢・空の文は記録しない", async () => {
		const { desk, store, requestId } = await deskWithQuestions();
		const answers: [string, QuestionAnswer, RegExp][] = [
			["screen", { kind: "option", optionId: "remove" }, /選択肢 remove/],
			["screen", { kind: "text", text: "  " }, /空です/],
			["color", { kind: "delegated" }, /質問 color はこの依頼にありません/],
		];
		for (const [questionId, answer, reason] of answers) {
			const outcome = await desk.answerWaiting({
				questionId,
				answer,
				user: alice,
			});
			expect(outcome).toEqual({
				kind: "rejected",
				reason: expect.stringMatching(reason),
			});
		}
		expect(store.list(requestId).map((q) => q.answer)).toEqual([null, null]);
	});
});

describe("英語のスレッド", () => {
	it("カードの文言とボタンを英語で出し、planner の質問と選択肢はそのまま出す", async () => {
		const { asked } = await deskWithQuestions("en");
		const card = questionCard(asked.request, asked.questions, "en");
		expect(card).toMatchObject({ title: "Open points" });
		expect(buttons(card).map((button) => button.label)).toEqual([
			"置き換える (recommended)",
			"並べて残す",
			"Let the agent decide",
			"メール",
			"Slack (recommended)",
			"Let the agent decide",
			"Let the agent decide the rest",
		]);
		expect(texts(card)).toContain("❓ 既存の通知設定画面はどうしますか？");
		expect(texts(card)).toContain("Other ideas: reply in the thread");
	});

	it("ボタンの ID と値は日本語のスレッドと同じ", async () => {
		const { asked } = await deskWithQuestions("en");
		const strip = (card: CardElement) =>
			buttons(card).map(({ id, value }) => ({ id, value }));
		expect(strip(questionCard(asked.request, asked.questions, "en"))).toEqual(
			strip(questionCard(asked.request, asked.questions, "ja")),
		);
	});

	it("回答した人と任せたことを英語で書き、押した人への知らせも英語にする", async () => {
		const { desk, asked } = await deskWithQuestions("en");
		const card = questionCard(asked.request, asked.questions, "en");
		const delegated = await press(
			desk,
			buttonLabelled(card, "Let the agent decide", 0),
			alice,
			"en",
		);
		expect(delegated.card && texts(delegated.card)).toContain(
			"✅ 置き換える (<@U1>, left to the agent)",
		);
		const unregistered = await press(
			desk,
			buttonLabelled(card, "メール"),
			mallory,
			"en",
		);
		expect(unregistered.ephemerals).toEqual([
			"You can't answer because you aren't registered. Tell the agent your GitHub username in the thread to link it",
		]);
		const last = await press(desk, buttonLabelled(card, "メール"), bob, "en");
		expect(last.card && texts(last.card)).toContain("✅ メール (<@U2>)");
		expect(last.card && texts(last.card)).toContain(
			"Posted the answers to the parent issue and re-planning",
		);
		const stale = await press(
			desk,
			buttonLabelled(card, "並べて残す"),
			alice,
			"en",
		);
		expect(stale.ephemerals).toEqual(["This request no longer takes answers"]);
	});

	it("親 Issue に書けなければ、送り直しを英語で促す", async () => {
		const { desk, asked, failComment } = await deskWithQuestions("en");
		failComment.push(forbidden());
		const failed = await press(
			desk,
			buttonLabelled(
				questionCard(asked.request, asked.questions, "en"),
				"Let the agent decide the rest",
			),
			alice,
			"en",
		);
		if (failed.card === undefined) {
			throw new Error("the card was not redrawn");
		}
		expect(texts(failed.card)).toContain(
			"All answered, but the answers couldn't be posted to the parent issue. Resend them",
		);
		expect(buttons(failed.card).map((button) => button.label)).toEqual([
			"Resend",
		]);
	});

	it("記録できない回答の理由を英語で返す", async () => {
		const { desk, requestId } = await deskWithQuestions("en");
		const reasons: string[] = [];
		for (const [questionId, answer] of [
			["color", { kind: "delegated" }],
			["screen", { kind: "option", optionId: "remove" }],
			["screen", { kind: "text", text: " " }],
		] as const) {
			const outcome = await desk.answerWaiting({
				questionId,
				answer,
				user: alice,
			});
			reasons.push(outcome.kind === "rejected" ? outcome.reason : outcome.kind);
		}
		expect(reasons).toEqual([
			"Question color isn't in this request. Re-planning may have dropped it",
			"Question screen has no option remove (options: replace, keep)",
			"The free-form answer is empty",
		]);
		await expect(desk.ask(requestId, [])).rejects.toThrow(
			"The planner's result has no open points",
		);
	});
});
