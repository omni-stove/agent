import {
	type AnswerDecisionOutput,
	answerDecision,
} from "../../decisions/answer-decision-tool";
import type { Locale } from "../../i18n/locale";
import type { AnswerOutcome } from "../../questions/desk";
import { QuestionError } from "../../questions/errors";
import { questionWords } from "../../questions/messages";
import type {
	ChatUser,
	QuestionAnswer,
	QuestionRecord,
	ToolContext,
} from "../../types";
import type { DecisionAnswerer } from "./request-change";

/**
 * What `request`'s `answer` reads of the model's input. Any may be left out, which counts as `null`, since `request`
 * is not strict; exactly one of the ids and exactly one of `option_id` and `custom_text` must be given.
 */
export interface RequestAnswerInput {
	/** The id of an item of open_questions (the planner's). */
	question_id?: string | null;
	/** The id of an item of open_decisions. */
	decision_id?: number | null;
	/** The option the reply amounts to. */
	option_id?: string | null;
	/** The reply as a self-contained statement, when it fits no option. */
	custom_text?: string | null;
}

/** What `request`'s `answer` returns to the model for a question. */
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

/** What `request`'s `answer` returns to the model: the output for a question or for a decision. */
export type RequestAnswerOutput = AnswerQuestionOutput | AnswerDecisionOutput;

/** Records a free-form answer on the conversation's thread: `QuestionDesk.answerWaiting`. */
export type AnswerQuestion = (input: {
	questionId: string;
	answer: QuestionAnswer;
	user: ChatUser;
}) => Promise<AnswerOutcome>;

/** What {@link answerRequestOperation} needs. */
export interface RequestAnswerDeps {
	/**
	 * Records an answer to a question in the thread's SQLite and re-plans when it was the last one; `null` while the
	 * thread's request waits for no answers, when a `question_id` is refused.
	 */
	questions: AnswerQuestion | null;
	/**
	 * The thread's decisions (`DecisionDesk`): records an answer to a decision and hands it back to GitHub. A
	 * `decision_id` is refused while `open()` is empty.
	 */
	decisions: DecisionAnswerer;
}

/**
 * Records a reply as the answer to one item of the thread's open questions (the planner's, by `question_id`) or
 * open decisions (by `decision_id`), for `request`'s `answer`: as one of its options, or as free text when it fits
 * none. The id the model fills says which list the item is from. The reply and the reasons it throws are in the
 * thread's language (`ToolContext.locale`), but for the refusals of how the input is written, which are meant for
 * the model.
 *
 * @param input The fields as the model sent them; a missing one counts as `null`.
 * @param context The call's user and locale.
 * @returns For a question, what was recorded and how many are left; for a decision, what was recorded and done
 *   (`answerDecision`).
 * @throws {QuestionError} When not exactly one id or not exactly one of `option_id` and `custom_text` is given, the
 *   list the id is from is empty, or the question's answer is refused; the model can fix each.
 * @throws {ToolError} From `answerDecision`, when the decision cannot be answered.
 * @feature request
 */
export async function answerRequestOperation(
	deps: RequestAnswerDeps,
	input: RequestAnswerInput,
	context: ToolContext,
): Promise<RequestAnswerOutput> {
	const optionId = trimmed(input.option_id);
	const text = trimmed(input.custom_text);
	// Instructions to the model about its own input, so they are not in the thread's language.
	if ((optionId === null) === (text === null)) {
		throw new QuestionError(
			"option_id と custom_text のどちらか一方だけを指定してください",
		);
	}
	const questionId = trimmed(input.question_id);
	const decisionId =
		typeof input.decision_id === "number" ? input.decision_id : null;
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
		if (deps.decisions.open().length === 0) {
			throw new QuestionError("open_decisions は空です");
		}
		return answerDecision(
			(each) => deps.decisions.answer(each),
			{ decisionId, answer },
			context,
		);
	}
	if (deps.questions === null || questionId === null) {
		throw new QuestionError("open_questions は空です");
	}
	return answerQuestion(deps.questions, questionId, answer, context);
}

function trimmed(value: unknown): string | null {
	return typeof value === "string" ? value.trim() || null : null;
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
