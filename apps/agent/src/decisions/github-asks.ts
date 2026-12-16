import type { Locale } from "../i18n/locale";
import type { DecisionRecord, NeedsDecision, PullRequestStall } from "../types";
import { TAKE_OVER_OPTION } from "./ci-gate";
import { decisionWords } from "./messages";

/** The option of a `no-change` decision that closes the issue. */
export const CLOSE_OPTION = "close";

/** The option of a `stuck-pr` decision that runs CI Gate's autofix again. */
export const REFIX_OPTION = "refix";

/**
 * Returns the request `fix-request.yml` is given when 「修正をやり直す」 runs a stuck PR's fix again
 * (`GitHubOperations.requestFix`): resolve the conflicts with the base, and fix CI and the review comments.
 *
 * @param note What the person wrote on how to fix it, put after the standing request; `null` when there is none.
 */
export function refixRequest(note: string | null): string {
	// Read by fix-request.yml rather than by people in the thread, so it stays in Japanese in every thread.
	const standing =
		"base とのコンフリクトがあれば解消し、CI の失敗と未解決のレビュー指摘が残っていれば直す。";
	return note === null ? standing : `${standing}\n\n直し方の指示:\n${note}`;
}

/**
 * Returns the request `fix-request.yml` is given when someone asks in a thread to change an open pull request
 * (`change_request`): their instruction, then who asked.
 *
 * @param instruction What to change, as the conversation model wrote it from the posts.
 * @param login The GitHub login of who asked, written without `@` so that the request does not notify them.
 */
export function pullFixRequest(instruction: string, login: string): string {
	return `${instruction.trim()}\n\n- 依頼者: ${login}`;
}

/**
 * What handing a decided decision back to GitHub does, after the answer is commented on the PR (or issue).
 *
 * - `relabel`: takes the worker's label off the issue and puts it back on, which resumes the worker.
 * - `unlabel`: takes the worker's label off and leaves it off; the PR is taken over by hand.
 * - `close`: closes the issue as completed.
 * - `refix`: has `fix-request.yml` fix the PR again ({@link refixRequest}, with a free-text answer as the note),
 *   which resolves the conflicts with the base and fixes CI and the review comments.
 */
export type ResumeAction = "relabel" | "unlabel" | "close" | "refix";

/**
 * Returns what handing `decision` back to GitHub does, by its origin and answer. A free-text answer resumes
 * whatever is to read it: the worker, or for a stuck PR CI Gate's autofix.
 *
 * Used by `DecisionDesk` to hand the answer back, and by the decision card and comment to say what happened.
 */
export function resumeAction(decision: DecisionRecord): ResumeAction {
	const chosen = decision.answer?.optionId ?? null;
	switch (decision.origin) {
		case "issue-worker":
			return "relabel";
		case "ci-gate":
			return chosen === TAKE_OVER_OPTION ? "unlabel" : "relabel";
		case "no-change":
			return chosen === CLOSE_OPTION ? "close" : "relabel";
		case "stuck-pr":
			return chosen === TAKE_OVER_OPTION ? "unlabel" : "refix";
	}
}

/**
 * Builds the decision the agent asks when issue-worker ended without changing anything on an issue: close
 * the issue, or reply in the thread with what to do instead (which resumes the worker with it). There is no
 * recommendation, so the card has no 「任せる」.
 *
 * @param message The agent's reason, quoted from the worker's comment; `""` when it gave none.
 * @param resumeLabel The label that starts issue-worker on the issue.
 * @param locale The thread's language, which the reason and options are written and kept in.
 * @feature answer_question
 */
export function noChangeDecision(
	input: {
		message: string;
		resumeLabel: string;
	},
	locale: Locale,
): NeedsDecision {
	const words = decisionWords(locale);
	const reason = [
		words.noChangeReason,
		...(input.message === "" ? [] : ["", words.workerNote(input.message)]),
	].join("\n");
	return {
		reason,
		options: [{ id: CLOSE_OPTION, ...words.closeIssue }],
		resume_label: input.resumeLabel,
	};
}

/**
 * Builds the decision the agent asks when CI Gate left a PR for a person: run its autofix again, or take the
 * PR over by hand. A reply in the thread is commented on the PR and runs the fix again with the reply as its
 * instructions. There is no recommendation, so the card has no 「任せる」.
 *
 * @param resumeLabel The label that started issue-worker on the PR's issue; 「手元で引き取る」 takes it off.
 * @param locale The thread's language, which the reason and options are written and kept in.
 * @feature answer_question, change_request
 */
export function stuckPullRequestDecision(
	input: {
		stall: PullRequestStall;
		resumeLabel: string;
	},
	locale: Locale,
): NeedsDecision {
	const words = decisionWords(locale);
	return {
		reason: words.stuckReason(input.stall),
		options: [
			{ id: REFIX_OPTION, ...words.refix },
			{ id: TAKE_OVER_OPTION, ...words.takeOverStuck },
		],
		resume_label: input.resumeLabel,
	};
}
