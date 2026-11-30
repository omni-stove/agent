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
	const store = new ThreadStore(run, () => 5);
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
