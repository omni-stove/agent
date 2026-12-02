import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type {
	DecisionOption,
	DecisionRecord,
	NeedsDecision,
	PullRequestStall,
} from "../types";
import { TAKE_OVER_OPTION } from "./ci-gate";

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
	const standing =
		"base とのコンフリクトがあれば解消し、CI の失敗と未解決のレビュー指摘が残っていれば直す。";
	return note === null ? standing : `${standing}\n\n直し方の指示:\n${note}`;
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
 * Builds the decision the agent asks when issue-worker ended without changing anything on issue `issue`: close
 * the issue, or reply in the thread with what to do instead (which resumes the worker with it). There is no
 * recommendation, so the card has no 「任せる」.
 *
 * @param message The agent's reason, quoted from the worker's comment; `""` when it gave none.
 * @param resumeLabel The label that starts issue-worker on the issue.
 * @param locale The thread's language, which the reason and options are written and kept in.
 */
export function noChangeDecision(
	input: {
		issue: number;
		message: string;
		resumeLabel: string;
	},
	locale: Locale = DEFAULT_LOCALE,
): NeedsDecision {
	const reason = [
		`#${input.issue} は、worker が何も変更せずに終わったため PR がありません。閉じますか？ 別のやり方で進めるなら、スレッドに指示を返信してください。`,
		...(input.message === "" ? [] : ["", `worker の説明: ${input.message}`]),
	].join("\n");
	const options: DecisionOption[] = [
		{
			id: CLOSE_OPTION,
			label: "Issue を閉じる",
			description: "やることが残っていないものとして Issue を閉じる",
		},
	];
	return { reason, options, resume_label: input.resumeLabel };
}

/**
 * Builds the decision the agent asks when CI Gate left PR `pr` for a person: run its autofix again, or take the
 * PR over by hand. A reply in the thread is commented on the PR and runs the fix again with the reply as its
 * instructions. There is no recommendation, so the card has no 「任せる」.
 *
 * @param resumeLabel The label that started issue-worker on the PR's issue; 「手元で引き取る」 takes it off.
 * @param locale The thread's language, which the reason and options are written and kept in.
 */
export function stuckPullRequestDecision(
	input: {
		pr: number;
		stall: PullRequestStall;
		resumeLabel: string;
	},
	locale: Locale = DEFAULT_LOCALE,
): NeedsDecision {
	const why =
		input.stall === "conflict"
			? `PR #${input.pr} が base とコンフリクトし、自動では解消できませんでした。`
			: `PR #${input.pr} の自動修正を続けても、CI かレビューの指摘が直りませんでした。`;
	const options: DecisionOption[] = [
		{
			id: REFIX_OPTION,
			label: "修正をやり直す",
			description:
				"自動修正をもう一度走らせ、コンフリクトの解消と CI・レビュー指摘の修正を試させる",
		},
		{
			id: TAKE_OVER_OPTION,
			label: "手元で引き取る",
			description:
				"worker のラベルを外し、以降は手元で PR を直す（push すると自動修正も再開する）",
		},
	];
	return {
		reason: `${why}どう進めますか？ 直し方の指示があれば、スレッドに返信してください。`,
		options,
		resume_label: input.resumeLabel,
	};
}
