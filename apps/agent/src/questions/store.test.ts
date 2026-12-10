import { describe, expect, it } from "vitest";
import type { PlannerQuestion } from "../types";
import { QuestionError } from "./errors";
import { ThreadStore } from "./store";
import {
	alice,
	insertRequest,
	threadDatabase,
	twoQuestions,
} from "./thread.test-helper";

function setup() {
	const run = threadDatabase();
	const store = new ThreadStore(
		run,
		() => 5,
		() => "ja",
	);
	const requestId = insertRequest(run);
	return { run, store, requestId };
}

describe("ThreadStore.record", () => {
	it("planner の順に質問を返し、計画し直しで順番が変わればそれに従う", () => {
		const { store, requestId } = setup();
		store.record(requestId, twoQuestions);
		const reordered = [...twoQuestions].reverse();
		const ids = store
			.record(requestId, reordered)
			.map((question) => question.questionId);
		expect(ids).toEqual(["channel", "screen"]);
	});

	it("計画し直しても同じ質問 ID の回答は残り、無くなった質問は消える", () => {
		const { store, requestId } = setup();
		store.record(requestId, twoQuestions);
		store.answer({
			requestId,
			questionId: "screen",
			answer: { kind: "option", optionId: "keep" },
			answeredBy: alice,
		});
		const [screen] = twoQuestions;
		if (screen === undefined) {
			throw new Error("missing fixture");
		}
		const replanned = store.record(requestId, [
			{ ...screen, question: "古い画面はどうしますか？" },
		]);
		expect(replanned).toHaveLength(1);
		expect(replanned[0]).toMatchObject({
			question: "古い画面はどうしますか？",
			answer: { optionId: "keep", answeredBy: alice, answeredAt: 5 },
		});
	});

	it("選んだ選択肢が計画し直しで無くなったら、聞き直す", () => {
		const { store, requestId } = setup();
		store.record(requestId, twoQuestions);
		store.answer({
			requestId,
			questionId: "screen",
			answer: { kind: "delegated" },
			answeredBy: alice,
		});
		const changed: PlannerQuestion = {
			id: "screen",
			question: "既存の画面は？",
			options: [{ id: "keep", label: "残す", description: "" }],
			recommended: "keep",
		};
		const [screen] = store.record(requestId, [changed]);
		expect(screen?.answer).toBe(null);
	});

	const broken: [string, PlannerQuestion[]][] = [
		["質問 ID の重複", [...twoQuestions, ...twoQuestions]],
		[
			"選択肢が無い",
			[{ id: "q", question: "q", options: [], recommended: "a" }],
		],
		[
			"選択肢 ID の重複",
			[
				{
					id: "q",
					question: "q",
					options: [
						{ id: "a", label: "a", description: "" },
						{ id: "a", label: "b", description: "" },
					],
					recommended: "a",
				},
			],
		],
		[
			"選択肢に無い推奨案",
			[
				{
					id: "q",
					question: "q",
					options: [{ id: "a", label: "a", description: "" }],
					recommended: "b",
				},
			],
		],
	];
	it.each(broken)("%s は拒み、何も書かない", (_, questions) => {
		const { store, requestId } = setup();
		expect(() => store.record(requestId, questions)).toThrow(QuestionError);
		expect(store.list(requestId)).toEqual([]);
	});
});

describe("ThreadStore.transition", () => {
	it("今の状態が合うときだけ移す", () => {
		const { store, requestId } = setup();
		expect(store.transition(requestId, "waiting", "planning")).toBe(false);
		expect(store.transition(requestId, "planning", "waiting")).toBe(true);
		expect(store.request(requestId)).toMatchObject({
			status: "waiting",
			updatedAt: 5,
		});
		expect(store.latestRequestIn("waiting")?.id).toBe(requestId);
		expect(store.latestRequestIn("filed")).toBe(null);
	});

	it("無い依頼は null", () => {
		const { store } = setup();
		expect(store.request(999)).toBe(null);
		expect(store.transition(999, "planning", "waiting")).toBe(false);
	});
});

describe("ThreadStore.openRequest", () => {
	const input = {
		repo: "acme/app",
		delegateAll: true,
		requestedBy: alice,
	} as const;

	it("親 Issue の無い planning の依頼を作り、Issue は1回だけ付けられる", () => {
		const store = new ThreadStore(
			threadDatabase(),
			() => 7,
			() => "ja",
		);
		const opened = store.openRequest(input);
		expect(opened).toEqual({
			id: opened?.id,
			repo: "acme/app",
			issueNumber: null,
			status: "planning",
			delegateAll: true,
			requestedBy: alice,
			createdAt: 7,
			updatedAt: 7,
		});
		const id = opened?.id ?? 0;
		expect(store.attachIssue(id, 12)?.issueNumber).toBe(12);
		expect(store.attachIssue(id, 13)).toBe(null);
		expect(store.latestRequest()?.issueNumber).toBe(12);
	});

	it("計画中か回答待ちの依頼があれば作らず、終わった依頼だけなら作る", () => {
		const run = threadDatabase();
		const store = new ThreadStore(
			run,
			() => 7,
			() => "ja",
		);
		const first = insertRequest(run, "waiting");
		expect(store.openRequest(input)).toBe(null);
		store.transition(first, "waiting", "filed");
		const second = store.openRequest(input);
		expect(second?.id).toBeGreaterThan(first);
		expect(store.openRequest(input)).toBe(null);
		expect(store.latestRequest()?.id).toBe(second?.id);
	});

	it("held の依頼は計画中の依頼があっても作れ、その後の通常の依頼も止めない", () => {
		const run = threadDatabase();
		const store = new ThreadStore(
			run,
			() => 7,
			() => "ja",
		);
		const held = store.openRequest({ ...input, status: "held" });
		expect(held).toMatchObject({ status: "held", issueNumber: null });
		const planned = store.openRequest(input);
		expect(planned).toMatchObject({ status: "planning" });
		expect(store.openRequest({ ...input, status: "held" })).toMatchObject({
			status: "held",
		});
		expect(store.openRequest(input)).toBe(null);
	});
});

describe("ThreadStore と held の依頼", () => {
	function setupHeld() {
		const run = threadDatabase();
		const store = new ThreadStore(
			run,
			() => 5,
			() => "ja",
		);
		return { run, store, held: insertRequest(run, "held") };
	}

	it("held から planning へは、ほかに計画中か回答待ちの依頼が無いときだけ移せる", () => {
		const { run, store, held } = setupHeld();
		const other = insertRequest(run, "waiting");
		expect(store.otherRequestPlanned(held)).toBe(true);
		expect(store.transition(held, "held", "planning")).toBe(false);
		expect(store.request(held)?.status).toBe("held");

		store.transition(other, "waiting", "filed");
		expect(store.otherRequestPlanned(held)).toBe(false);
		expect(store.transition(held, "held", "planning")).toBe(true);
		expect(store.request(held)).toMatchObject({
			status: "planning",
			updatedAt: 5,
		});
		expect(store.transition(held, "planning", "held")).toBe(true);
	});

	it("held から取り消しへは、計画中の依頼があっても移せる", () => {
		const { run, store, held } = setupHeld();
		insertRequest(run, "planning");
		expect(store.transition(held, "held", "cancelled")).toBe(true);
	});

	it("親 Issue のある held の依頼は、進み具合を読む依頼として返る", () => {
		const { run, store, held } = setupHeld();
		insertRequest(run, "cancelled");
		expect(store.latestRequestWithIssue()?.id).toBe(held);
		expect(store.latestRequestIn("held")?.id).toBe(held);
	});
});

describe("ThreadStore.rememberCard", () => {
	it("覚えるまでは null で、計画し直しで新しいカードを覚えたらそちらを返す", () => {
		const { store, requestId } = setup();
		expect(store.cardMessageId(requestId)).toBe(null);
		store.rememberCard(requestId, "1700000100.000001");
		store.rememberCard(requestId, "1700000100.000002");
		expect(store.cardMessageId(requestId)).toBe("1700000100.000002");
		expect(store.cardMessageId(requestId + 1)).toBe(null);
	});
});
