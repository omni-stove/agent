import type {
	ChatUser,
	ConversationTool,
	QuestionAnswer,
	QuestionRecord,
} from "../types";
import type { AnswerOutcome } from "./desk";
import { QuestionError } from "./errors";

/** The input of `answer_question`, as the model sends it. */
export interface AnswerQuestionInput {
	question_id: string;
	option_id: string | null;
	custom_text: string | null;
}

/** What `answer_question` returns to the model. */
export interface AnswerQuestionOutput {
	/** The answer as recorded, e.g. 「B（古い画面は設定から隠す）」, for the model's one-line reply. */
	recorded: string;
	/** How many of the request's questions are still unanswered. */
	remaining: number;
	/** All answers were posted to the parent issue and the planner was started again. */
	replanned: boolean;
	/** Why posting the answers to the parent issue failed; `null` if it did not. */
	error: string | null;
}

/** Records a free-form answer on the conversation's thread: `QuestionDesk.answerWaiting`. */
export type AnswerQuestion = (input: {
	questionId: string;
	answer: QuestionAnswer;
	user: ChatUser;
}) => Promise<AnswerOutcome>;

/**
 * Builds the conversation tool `answer_question`, which records a reply that answers one of the planner's
 * questions in the thread: as one of its options, or as free text when it fits none.
 *
 * The tool is `strict`, so the input always has all three fields; exactly one of `option_id` and
 * `custom_text` must be non-null. Register it in the turn's `ToolRegistry`.
 *
 * @param answer Records the answer in the thread's SQLite and re-plans when it was the last one.
 */
export function answerQuestionTool(
	answer: AnswerQuestion,
): ConversationTool<AnswerQuestionInput, AnswerQuestionOutput> {
	return {
		name: "answer_question",
		description: [
			"Record the user's reply as the answer to one of the planner's open questions in this thread",
			"(one of open_questions). Use it only for replies that answer a question in words instead of pressing",
			"a button; never for an issue worker's open_decisions, which go to answer_decision.",
			"Set option_id when the reply amounts to one of the question's options, otherwise set custom_text",
			"to a concise, self-contained statement of what the user wants (in the user's language); set the",
			"other field to null. After it succeeds, reply in one line such as 「B（古い画面は設定から隠す）で進めます」",
			"using `recorded`. If `error` is set, tell the user the answers could not be posted and why.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				question_id: {
					type: "string",
					description: "The question's ID, as shown in open_questions.",
				},
				option_id: {
					type: ["string", "null"],
					description:
						"The chosen option's ID, or null for a free-text answer.",
				},
				custom_text: {
					type: ["string", "null"],
					description: "The answer in words, or null when option_id is set.",
				},
			},
			required: ["question_id", "option_id", "custom_text"],
			additionalProperties: false,
		},
		async run(input, context) {
			const optionId = input.option_id?.trim() || null;
			const text = input.custom_text?.trim() || null;
			if ((optionId === null) === (text === null)) {
				throw new QuestionError(
					"option_id と custom_text のどちらか一方だけを指定してください",
				);
			}
			const outcome = await answer({
				questionId: input.question_id,
				answer:
					optionId !== null
						? { kind: "option", optionId }
						: { kind: "text", text: text ?? "" },
				user: context.user,
			});
			if (outcome.kind === "rejected") {
				throw new QuestionError(outcome.reason);
			}
			if (outcome.kind === "unregistered") {
				throw new QuestionError(
					"この人は登録されていないため、回答を記録できません",
				);
			}
			if (outcome.kind === "closed") {
				throw new QuestionError(
					"この依頼はもう回答を受け付けていません（計画し直し中か、起票済み・取り消し済み）",
				);
			}
			const question = outcome.questions.find(
				(candidate) => candidate.questionId === input.question_id,
			);
			return {
				recorded: question === undefined ? "" : recordedAs(question),
				remaining: outcome.questions.filter((q) => q.answer === null).length,
				replanned: outcome.kind === "replanned",
				error: outcome.kind === "replan_failed" ? outcome.reason : null,
			};
		},
	};
}

function recordedAs(question: QuestionRecord): string {
	const { answer } = question;
	if (answer === null) {
		return "";
	}
	if (answer.optionId === null) {
		return answer.text ?? "";
	}
	const option = question.options.find((o) => o.id === answer.optionId);
	if (option === undefined) {
		return answer.optionId;
	}
	return option.description === ""
		? option.label
		: `${option.label}（${option.description}）`;
}
