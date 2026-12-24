import { describe, expect, it } from "vitest";
import { GitHubError } from "../../github/errors";
import type { Locale } from "../../i18n/locale";
import {
	alice,
	deskWithQuestions,
	fakeUsers,
	forbidden,
	mallory,
	twoQuestions,
} from "../../questions/thread.test-helper";
import type { ReferenceLedger } from "../../references/types";
import { ToolRegistry } from "../../tools";
import type { RepoName, ToolContext } from "../../types";
import { requestTool } from "./request";
import type {
	AnswerQuestionOutput,
	RequestAnswerInput,
} from "./request-answer";
import { OPEN_DEPS } from "./request-open.test-helper";

async function setup(locale: Locale = "ja", waiting = true) {
	const fixture = await deskWithQuestions(locale);
	// Only `answer` is called here, so what the other operations need is stubbed.
	const request = requestTool({
		store: fixture.store,
		github: fixture.github,
		users: fakeUsers(),
		events: fixture.metrics.eventLog,
		schedule: async () => {},
		runs: { activeOn: async () => [] },
		ledger: { list: async () => [] } as unknown as ReferenceLedger,
		links: { find: async () => null, unlink: async () => {} },
		decisions: {
			open: () => [],
			answer: async () => ({ kind: "unregistered" as const }),
		},
		repo: "omni-stove/agent" as RepoName,
		...OPEN_DEPS,
		questions: waiting ? (input) => fixture.desk.answerWaiting(input) : null,
		blocked: null,
		unfiled: null,
		unasked: null,
	});
	const tool = {
		run: (input: RequestAnswerInput, at: ToolContext) =>
			request.run(
				{ operation: "answer", ...input },
				at,
			) as Promise<AnswerQuestionOutput>,
	};
	const context = (user = alice) =>
		({
			threadId: "slack:C1:1.0",
			user,
			locale,
			timeZone: "Asia/Tokyo",
		}) as unknown as ToolContext;
	return { ...fixture, request, tool, context };
}

describe("request: answer", () => {
	it("request の operation に answer を出し、回答の4つのフィールドを入力に持つ", async () => {
		const { request } = await setup();
		const [definition] = new ToolRegistry().register(request).definitions();
		const schema = definition?.input_schema as {
			properties: Record<string, { type?: unknown; enum?: string[] }>;
			required: string[];
		};
		expect(definition?.name).toBe("request");
		expect(schema.properties.operation?.enum).toContain("answer");
		expect(schema.properties.question_id?.type).toEqual(["string", "null"]);
		expect(schema.properties.decision_id?.type).toEqual(["integer", "null"]);
		expect(schema.properties.option_id?.type).toEqual(["string", "null"]);
		expect(schema.properties.custom_text?.type).toEqual(["string", "null"]);
		expect(schema.required).toEqual(["operation"]);
		expect(definition?.description).toMatch(/question_id/);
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

	it("使わないフィールドを省いた入力も null として受け取る", async () => {
		const { tool, context } = await setup();
		const output = await tool.run(
			{ question_id: "screen", option_id: "keep" },
			context(),
		);
		expect(output).toMatchObject({
			recorded: "並べて残す（設定から隠す）",
			remaining: 1,
		});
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

	it("question_id と decision_id の両方、またはどちらも無い入力は拒む", async () => {
		const { tool, context } = await setup();
		await expect(
			tool.run(
				{ question_id: "screen", decision_id: 1, option_id: "keep" },
				context(),
			),
		).rejects.toThrow(
			"question_id と decision_id のどちらか一方だけを指定してください",
		);
		await expect(tool.run({ option_id: "keep" }, context())).rejects.toThrow(
			"question_id と decision_id のどちらか一方だけを指定してください",
		);
	});

	it("開いている判断が無ければ decision_id の回答を拒む", async () => {
		const { tool, context } = await setup();
		await expect(
			tool.run({ decision_id: 1, option_id: "keep" }, context()),
		).rejects.toThrow("open_decisions は空です");
	});

	it("質問の回答待ちでなければ question_id の回答を拒む", async () => {
		const { tool, context, store, requestId } = await setup("ja", false);
		await expect(
			tool.run({ question_id: "screen", option_id: "keep" }, context()),
		).rejects.toThrow("open_questions は空です");
		expect(store.list(requestId)[0]?.answer).toBe(null);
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
