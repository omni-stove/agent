import {
	type AnswerDecision,
	type AnswerDecisionOutput,
	answerDecision,
} from "../decisions/answer-decision-tool";
import type { Locale } from "../i18n/locale";
import type {
	ChatUser,
	ConversationTool,
	QuestionAnswer,
	QuestionRecord,
	ToolContext,
} from "../types";
import type { AnswerOutcome } from "./desk";
import { QuestionError } from "./errors";
import { questionWords } from "./messages";

/** The input of `answer_question`, as the model sends it. */
export interface AnswerQuestionInput {
	question_id: string | null;
	decision_id: number | null;
	option_id: string | null;
	custom_text: string | null;
}

/** What `answer_question` returns to the model for a question. */
export interface AnswerQuestionOutput {
	/** The line to post to the thread: the answer as recorded, and what happens next or what failed. */
	reply: string;
	/** The answer as recorded, e.g. 「B（古い画面は設定から隠す）」. */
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
 * Builds the conversation tool `answer_question`, which records a reply that answers one item of the thread's
 * open questions (the planner's, by `question_id`) or open decisions (by `decision_id`): as one of its options, or
 * as free text when it fits none. One tool takes both so that the model does not have to tell two alike tools
 * apart; the id it fills says which list the item is from.
 *
 * The tool is `strict`, so the input always has all four fields; exactly one of the ids and exactly one of
 * `option_id` and `custom_text` must be non-null. Offer it while either list has an item, and register it in the
 * turn's `ToolRegistry`. The reply and the reasons it throws are in the thread's language (`ToolContext.locale`).
 *
 * @param deps `questions` records an answer to a question in the thread's SQLite and re-plans when it was the
 *   last one; `decisions` records an answer to a decision and hands it back to GitHub (`answerDecision`). `null`
 *   for a list with no open item, whose id is then refused.
 * @feature answer_question
 */
export function answerQuestionTool(deps: {
	questions: AnswerQuestion | null;
	decisions: AnswerDecision | null;
}): ConversationTool<
	AnswerQuestionInput,
	AnswerQuestionOutput | AnswerDecisionOutput
> {
	return {
		name: "answer_question",
		description: [
			"Record the user's reply in words as the answer to one item of open_questions (give its id as",
			"question_id) or of open_decisions (give its id as decision_id); set the other id to null. Set option_id",
			"when the reply amounts to one of the item's options, otherwise custom_text, a self-contained statement",
			"of what the user wants in the user's language; set the other to null. An ordinal in the reply is the",
			"option at that position, counting from 1.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				question_id: {
					type: ["string", "null"],
				},
				decision_id: {
					type: ["integer", "null"],
				},
				option_id: {
					type: ["string", "null"],
				},
				custom_text: {
					type: ["string", "null"],
				},
			},
			required: ["question_id", "decision_id", "option_id", "custom_text"],
			additionalProperties: false,
		},
		async run(input, context) {
			const optionId = input.option_id?.trim() || null;
			const text = input.custom_text?.trim() || null;
			// Instructions to the model about its own input, so they are not in the thread's language.
			if ((optionId === null) === (text === null)) {
				throw new QuestionError(
					"option_id と custom_text のどちらか一方だけを指定してください",
				);
			}
			const questionId = input.question_id?.trim() || null;
			const decisionId = input.decision_id ?? null;
			if ((questionId === null) === (decisionId === null)) {
				throw new QuestionError(
					"question_id と decision_id のどちらか一方だけを指定してください",
				);
			}
			const answer =
				optionId !== null
					? { kind: "option" as const, optionId }
					: { kind: "text" as const, text: text ?? "" };
			if (decisionId !== null) {
				if (deps.decisions === null) {
					throw new QuestionError("open_decisions は空です");
				}
				return answerDecision(deps.decisions, { decisionId, answer }, context);
			}
			if (deps.questions === null || questionId === null) {
				throw new QuestionError("open_questions は空です");
			}
			return answerQuestion(deps.questions, questionId, answer, context);
		},
	};
}

async function answerQuestion(
	record: AnswerQuestion,
	questionId: string,
	answer: QuestionAnswer,
	context: ToolContext,
): Promise<AnswerQuestionOutput> {
	const words = questionWords(context.locale);
	const outcome = await record({ questionId, answer, user: context.user });
	if (outcome.kind === "rejected") {
		throw new QuestionError(outcome.reason);
	}
	if (outcome.kind === "unregistered") {
		throw new QuestionError(words.unregisteredAnswerer);
	}
	if (outcome.kind === "closed") {
		throw new QuestionError(words.closedForTool);
	}
	const question = outcome.questions.find(
		(candidate) => candidate.questionId === questionId,
	);
	const recorded =
		question === undefined ? "" : recordedAs(question, context.locale);
	const remaining = outcome.questions.filter((q) => q.answer === null).length;
	const error = outcome.kind === "replan_failed" ? outcome.reason : null;
	return {
		reply: answeredReply(
			recorded,
			remaining,
			outcome.kind,
			error,
			context.locale,
		),
		recorded,
		remaining,
		replanned: outcome.kind === "replanned",
		error,
	};
}

function answeredReply(
	recorded: string,
	remaining: number,
	kind: AnswerOutcome["kind"],
	error: string | null,
	locale: Locale,
): string {
	const words = questionWords(locale);
	if (error !== null) {
		return words.recordedButNotPosted(recorded, error);
	}
	if (kind === "replanned") {
		return words.recordedAndReplanning(recorded);
	}
	return words.recorded(recorded, remaining);
}

function recordedAs(question: QuestionRecord, locale: Locale): string {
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
		: questionWords(locale).optionWithDescription(
				option.label,
				option.description,
			);
}
