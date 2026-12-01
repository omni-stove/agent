import { ToolError } from "../conversation/errors";
import type {
	ChatUser,
	ConversationTool,
	DecisionAnswer,
	DecisionRecord,
} from "../types";
import type { DecisionOutcome } from "./desk";
import { type ResumeAction, resumeAction } from "./github-asks";

/** The input of `answer_decision`, as the model sends it. */
export interface AnswerDecisionInput {
	decision_id: number;
	option_id: string | null;
	custom_text: string | null;
}

/** What `answer_decision` returns to the model. */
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
 * Builds the conversation tool `answer_decision`, which records a reply that answers one of the thread's open
 * decisions (a worker's `needs_decision`, or one the agent asked for a stuck PR or a run that changed nothing): as one of its options, or as free text when it fits none. The answer is
 * then written to the PR (or issue) and handed back to GitHub (see `resumeAction`).
 *
 * The tool is `strict`, so the input always has all three fields; exactly one of `option_id` and
 * `custom_text` must be non-null. Register it in the turn's `ToolRegistry`.
 *
 * @param answer Records the answer in the thread's SQLite and hands it back to GitHub.
 */
export function answerDecisionTool(
	answer: AnswerDecision,
): ConversationTool<AnswerDecisionInput, AnswerDecisionOutput> {
	return {
		name: "answer_decision",
		description: [
			"Record the user's reply in words as the answer to one of open_decisions, which is then handed back to",
			"GitHub. Set option_id when the reply amounts to one of the decision's options, otherwise custom_text, a",
			"self-contained statement of what the user wants in the user's language; set the other to null.",
		].join(" "),
		strict: true,
		inputSchema: {
			type: "object",
			properties: {
				decision_id: {
					type: "integer",
					description: "The decision's integer ID, as shown in open_decisions.",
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
			required: ["decision_id", "option_id", "custom_text"],
			additionalProperties: false,
		},
		async run(input, context) {
			const optionId = input.option_id?.trim() || null;
			const text = input.custom_text?.trim() || null;
			if ((optionId === null) === (text === null)) {
				throw new ToolError(
					"option_id と custom_text のどちらか一方だけを指定してください",
				);
			}
			const outcome = await answer({
				decisionId: input.decision_id,
				answer:
					optionId !== null
						? { kind: "option", optionId }
						: { kind: "text", text: text ?? "" },
				user: context.user,
			});
			switch (outcome.kind) {
				case "rejected":
					throw new ToolError(outcome.reason);
				case "unregistered":
					throw new ToolError(
						"この人は登録されていないため、回答を記録できません",
					);
				case "closed":
					throw new ToolError(
						`この判断はもう決まっています（${recordedAs(outcome.decision)}）`,
					);
				case "resumed": {
					const recorded = recordedAs(outcome.decision);
					const done = resumeAction(outcome.decision);
					return {
						reply: `「${recorded}」と記録し、${DONE_TEXT[done]}`,
						recorded,
						done,
						error: null,
					};
				}
				case "resume_failed": {
					const recorded = recordedAs(outcome.decision);
					return {
						reply: `「${recorded}」と記録しましたが、GitHub に書けませんでした: ${outcome.reason}`,
						recorded,
						done: null,
						error: outcome.reason,
					};
				}
			}
		},
	};
}

const DONE_TEXT: Record<ResumeAction, string> = {
	relabel: "worker を再開しました",
	unlabel: "PR を手で引き取るので worker を止めました",
	close: "Issue を閉じました",
	refix: "PR の自動修正をもう一度動かしました",
};

function recordedAs(decision: DecisionRecord): string {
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
		: `${option.label}（${option.description}）`;
}
