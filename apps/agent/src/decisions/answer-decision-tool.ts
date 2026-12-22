import { ToolError } from "../conversation/errors";
import type { Locale } from "../i18n/locale";
import type {
	ChatUser,
	DecisionAnswer,
	DecisionRecord,
	ToolContext,
} from "../types";
import type { DecisionOutcome } from "./desk";
import { type ResumeAction, resumeAction } from "./github-asks";
import { decisionWords } from "./messages";

/** What `answer_question` returns to the model for a decision. */
export interface AnswerDecisionOutput {
	/** The line to post to the thread: the answer as recorded, and what was done or what failed. */
	reply: string;
	/** The answer as recorded, e.g. 「並べて残す（設定から隠す）」. */
	recorded: string;
	/**
	 * What was done once the decision was written to GitHub (see `ResumeAction`): `relabel` resumed the worker,
	 * `unlabel` stopped it as the PR is taken over by hand, `close` closed the issue, `refix` ran CI Gate's
	 * autofix on the PR again. `null` when writing to GitHub failed.
	 */
	done: ResumeAction | null;
	/** Why writing the decision to GitHub failed; `null` if it did not. */
	error: string | null;
}

/** Records a free-form answer to one of the thread's decisions: `DecisionDesk.answer`. */
export type AnswerDecision = (input: {
	decisionId: number;
	answer: DecisionAnswer;
	user: ChatUser;
}) => Promise<DecisionOutcome>;

/**
 * Records a reply in words as the answer to one of the thread's open decisions (a worker's `needs_decision`, or
 * one the agent asked for a stuck PR or a run that changed nothing), for `answer_question` when it is given a
 * `decision_id`. The answer is then written to the PR (or issue) and handed back to GitHub (see `resumeAction`).
 *
 * @param record Records the answer in the thread's SQLite and hands it back to GitHub.
 * @param input The decision and the answer, already checked to be one option or a non-empty text.
 * @param context The turn's; the reply and the reasons thrown are in its `locale`.
 * @returns What was recorded and done, for the model.
 * @throws {ToolError} When the decision cannot be answered by the user or was decided already, which is `final`,
 *   or the answer is refused (no such decision or option, a blank text), which the model can fix.
 */
export async function answerDecision(
	record: AnswerDecision,
	input: { decisionId: number; answer: DecisionAnswer },
	context: ToolContext,
): Promise<AnswerDecisionOutput> {
	const { locale } = context;
	const words = decisionWords(locale);
	const outcome = await record({ ...input, user: context.user });
	switch (outcome.kind) {
		case "rejected":
			throw new ToolError(outcome.reason);
		case "unregistered":
			throw new ToolError(words.unregisteredAnswerer, { final: true });
		case "closed":
			throw new ToolError(
				words.alreadyDecidedAs(recordedAs(outcome.decision, locale)),
				{ final: true },
			);
		case "resumed": {
			const recorded = recordedAs(outcome.decision, locale);
			const done = resumeAction(outcome.decision);
			return {
				reply: words.recordedAndDone(recorded, done),
				recorded,
				done,
				error: null,
			};
		}
		case "resume_failed": {
			const recorded = recordedAs(outcome.decision, locale);
			return {
				reply: words.recordedButNotWritten(recorded, outcome.reason),
				recorded,
				done: null,
				error: outcome.reason,
			};
		}
	}
}

/**
 * Returns a decided decision's answer as the thread is told it was recorded: the free text, or the chosen
 * option's label with its description, in `locale`. Used by `answer_question` and `request`'s `change` in their
 * replies; `""` for a decision not decided yet.
 */
export function recordedAs(decision: DecisionRecord, locale: Locale): string {
	const { answer } = decision;
	if (answer === null) {
		return "";
	}
	if (answer.optionId === null) {
		return answer.text ?? "";
	}
	const option = decision.options.find((o) => o.id === answer.optionId);
	if (option === undefined) {
		return answer.optionId;
	}
	return option.description === ""
		? option.label
		: decisionWords(locale).optionWithDescription(
				option.label,
				option.description,
			);
}
