import { describe, expect, it } from "vitest";
import { ToolRegistry } from "../tools";
import type { ToolContext } from "../types";
import { answerQuestionTool } from "./answer-question-tool";
import {
	alice,
	deskWithQuestions,
	forbidden,
	mallory,
} from "./thread.test-helper";

async function setup() {
	const fixture = await deskWithQuestions();
	const tool = answerQuestionTool((input) => fixture.desk.answerWaiting(input));
	const context = (user = alice) =>
		({ threadId: "slack:C1:1.0", user }) as unknown as ToolContext;
	return { ...fixture, tool, context };
}

describe("answer_question", () => {
	it("strict な tool として登録できる", async () => {
		const { tool } = await setup();
		const [definition] = new ToolRegistry().register(tool).definitions();
		expect(definition).toMatchObject({
			name: "answer_question",
			strict: true,
			input_schema: {
				required: ["question_id", "option_id", "custom_text"],
				additionalProperties: false,
			},
		});
	});

	it("選択肢を選んだ回答を記録し、選んだものと残りの数を返す", async () => {
		const { tool, context, store, requestId } = await setup();
		const output = await tool.run(
			{ question_id: "screen", option_id: "keep", custom_text: null },
			context(),
		);
		expect(output).toEqual({
			reply: "「並べて残す（設定から隠す）」と記録しました（残りの質問 1 件）",
			recorded: "並べて残す（設定から隠す）",
			remaining: 1,
			replanned: false,
			error: null,
		});
		expect(store.list(requestId)[0]?.answer?.answeredBy).toEqual(alice);
	});

	it("自由な文の回答で全部そろえば計画し直す", async () => {
		const { tool, context, calls } = await setup();
		await tool.run(
			{ question_id: "screen", option_id: null, custom_text: "両方残す" },
			context(),
		);
		const output = await tool.run(
			{ question_id: "channel", option_id: null, custom_text: "Teams に送る" },
			context(),
		);
		expect(output).toEqual({
			reply: "「Teams に送る」と記録しました。回答がそろったので計画し直します",
			recorded: "Teams に送る",
			remaining: 0,
			replanned: true,
			error: null,
		});
		expect(calls.map((call) => call.method)).toEqual([
			"commentOnIssue",
			"removeLabel",
			"addLabels",
		]);
	});

	it("親 Issue に書けなければ理由を返す", async () => {
		const { tool, context, failComment } = await setup();
		failComment.push(forbidden());
		await tool.run(
			{ question_id: "screen", option_id: "keep", custom_text: null },
			context(),
		);
		const output = await tool.run(
			{ question_id: "channel", option_id: "email", custom_text: null },
			context(),
		);
		expect(output).toMatchObject({
			replanned: false,
			error: forbidden().reason,
		});
	});

	it("選択肢と文の両方、またはどちらも無い入力は拒む", async () => {
		const { tool, context } = await setup();
		await expect(
			tool.run(
				{ question_id: "screen", option_id: "keep", custom_text: "x" },
				context(),
			),
		).rejects.toThrow(/どちらか一方/);
		await expect(
			tool.run(
				{ question_id: "screen", option_id: null, custom_text: " " },
				context(),
			),
		).rejects.toThrow(/どちらか一方/);
	});

	it("未登録の人の回答は記録しない", async () => {
		const { tool, context, store, requestId } = await setup();
		await expect(
			tool.run(
				{ question_id: "screen", option_id: "keep", custom_text: null },
				context(mallory),
			),
		).rejects.toThrow(/登録されていない/);
		expect(store.list(requestId)[0]?.answer).toBe(null);
	});
});
