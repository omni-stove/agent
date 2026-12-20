import { describe, expect, it } from "vitest";
import { GitHubError } from "../github/errors";
import type { Locale } from "../i18n/locale";
import { ToolRegistry } from "../tools";
import type { ToolContext } from "../types";
import { answerQuestionTool } from "./answer-question-tool";
import {
	alice,
	deskWithQuestions,
	forbidden,
	mallory,
	twoQuestions,
} from "./thread.test-helper";

async function setup(locale: Locale = "ja") {
	const fixture = await deskWithQuestions(locale);
	const tool = answerQuestionTool({
		questions: (input) => fixture.desk.answerWaiting(input),
		decisions: null,
	});
	const context = (user = alice) =>
		({
			threadId: "slack:C1:1.0",
			user,
			locale,
			timeZone: "Asia/Tokyo",
		}) as unknown as ToolContext;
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
				required: ["question_id", "decision_id", "option_id", "custom_text"],
				additionalProperties: false,
			},
		});
	});

	it("選択肢を選んだ回答を記録し、選んだものと残りの数を返す", async () => {
		const { tool, context, store, requestId } = await setup();
		const output = await tool.run(
			{
				question_id: "screen",
				decision_id: null,
				option_id: "keep",
				custom_text: null,
			},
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
			{
				question_id: "screen",
				decision_id: null,
				option_id: null,
				custom_text: "両方残す",
			},
			context(),
		);
		const output = await tool.run(
			{
				question_id: "channel",
				decision_id: null,
				option_id: null,
				custom_text: "Teams に送る",
			},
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
			{
				question_id: "screen",
				decision_id: null,
				option_id: "keep",
				custom_text: null,
			},
			context(),
		);
		const output = await tool.run(
			{
				question_id: "channel",
				decision_id: null,
				option_id: "email",
				custom_text: null,
			},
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
				{
					question_id: "screen",
					decision_id: null,
					option_id: "keep",
					custom_text: "x",
				},
				context(),
			),
		).rejects.toThrow(/どちらか一方/);
		await expect(
			tool.run(
				{
					question_id: "screen",
					decision_id: null,
					option_id: null,
					custom_text: " ",
				},
				context(),
			),
		).rejects.toThrow(/どちらか一方/);
	});

	it("未登録の人の回答は記録しない", async () => {
		const { tool, context, store, requestId } = await setup();
		await expect(
			tool.run(
				{
					question_id: "screen",
					decision_id: null,
					option_id: "keep",
					custom_text: null,
				},
				context(mallory),
			),
		).rejects.toThrow(/登録されていない/);
		expect(store.list(requestId)[0]?.answer).toBe(null);
	});

	describe("英語のスレッド", () => {
		it("記録したものと残りの数を英語で返し、残り1件は単数にする", async () => {
			const { tool, context } = await setup("en");
			const output = await tool.run(
				{
					question_id: "screen",
					decision_id: null,
					option_id: "keep",
					custom_text: null,
				},
				context(),
			);
			expect(output).toMatchObject({
				reply: 'Recorded "並べて残す (設定から隠す)" (1 question left)',
				recorded: "並べて残す (設定から隠す)",
			});
		});

		it("残りが2件以上なら複数にする", async () => {
			const { tool, context, desk, requestId } = await setup("en");
			await desk.ask(requestId, [
				...twoQuestions,
				{
					id: "timing",
					question: "いつ送りますか？",
					options: [{ id: "now", label: "すぐ", description: "" }],
					recommended: "now",
				},
			]);
			const output = await tool.run(
				{
					question_id: "timing",
					decision_id: null,
					option_id: "now",
					custom_text: null,
				},
				context(),
			);
			expect(output.reply).toBe('Recorded "すぐ" (2 questions left)');
		});

		it("全部そろえば計画し直すことを、書けなければ理由を英語で返す", async () => {
			const replanned = await setup("en");
			await replanned.tool.run(
				{
					question_id: "screen",
					decision_id: null,
					option_id: null,
					custom_text: "Keep both",
				},
				replanned.context(),
			);
			expect(
				(
					await replanned.tool.run(
						{
							question_id: "channel",
							decision_id: null,
							option_id: "email",
							custom_text: null,
						},
						replanned.context(),
					)
				).reply,
			).toBe(
				'Recorded "メール". All questions are answered, so the request is being re-planned',
			);

			const failing = await setup("en");
			failing.failComment.push(
				new GitHubError(
					"comment on #42",
					"Couldn't comment on #42: the agent's GitHub App lacks the permission",
					403,
					"POST /repos/omni-stove/agent/issues/42/comments → 403",
				),
			);
			await failing.tool.run(
				{
					question_id: "screen",
					decision_id: null,
					option_id: "keep",
					custom_text: null,
				},
				failing.context(),
			);
			expect(
				(
					await failing.tool.run(
						{
							question_id: "channel",
							decision_id: null,
							option_id: "email",
							custom_text: null,
						},
						failing.context(),
					)
				).reply,
			).toBe(
				`Recorded "メール", but couldn't post the answers to the parent issue: Couldn't comment on #42: the agent's GitHub App lacks the permission`,
			);
		});

		it("記録できない理由を英語で返す", async () => {
			const { tool, context } = await setup("en");
			await expect(
				tool.run(
					{
						question_id: "screen",
						decision_id: null,
						option_id: "keep",
						custom_text: null,
					},
					context(mallory),
				),
			).rejects.toThrow(
				"This person isn't registered, so their answer can't be recorded",
			);
			await tool.run(
				{
					question_id: "screen",
					decision_id: null,
					option_id: "keep",
					custom_text: null,
				},
				context(),
			);
			await tool.run(
				{
					question_id: "channel",
					decision_id: null,
					option_id: "email",
					custom_text: null,
				},
				context(),
			);
			await expect(
				tool.run(
					{
						question_id: "screen",
						decision_id: null,
						option_id: "replace",
						custom_text: null,
					},
					context(),
				),
			).rejects.toThrow("No question in this thread is waiting for an answer");
		});
	});
});
