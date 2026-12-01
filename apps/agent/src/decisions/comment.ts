import type { DecisionRecord } from "../types";
import { resumeAction } from "./github-asks";

/** The heading of the comment that hands a decision back to the worker. */
export const DECISION_HEADING = "## 決めたこと";

/**
 * Builds the comment that writes a decided decision down on its PR (or issue) for the worker or CI Gate's autofix
 * to resume from: which run asked (issue-worker, CI Gate, or the agent on a run that changed nothing or left a
 * PR for a person), what happens next (see `resumeAction`), what was asked, what was chosen (or the free text),
 * who decided and whether it was left to the agent.
 *
 * @param decision The decided decision.
 * @param login The decider's GitHub login, or `null` if they are no longer registered (then
 *   `platform:userId` is written). Written without `@`, so that deciding does not notify them on GitHub.
 * @throws If the decision is not decided: the worker would resume without an answer.
 */
export function decisionComment(
	decision: DecisionRecord,
	login: string | null,
): string {
	const { answer } = decision;
	if (answer === null) {
		throw new Error(`decision ${decision.id} is not decided`);
	}
	const lines = [
		DECISION_HEADING,
		"",
		`${askedBy(decision)}${NEXT[resumeAction(decision)]}`,
		"",
		`### ${oneLine(decision.reason)}`,
		"",
	];
	if (answer.optionId !== null) {
		const option = decision.options.find((o) => o.id === answer.optionId);
		if (option === undefined) {
			lines.push(`- 選んだもの: \`${answer.optionId}\``);
		} else {
			const description =
				option.description.trim() === ""
					? ""
					: `: ${oneLine(option.description)}`;
			lines.push(
				`- 選んだもの: ${oneLine(option.label)}（\`${option.id}\`）${description}`,
			);
		}
	} else {
		lines.push(`- 回答（自由入力）: ${indent(answer.text ?? "")}`);
	}
	const { platform, userId } = answer.decidedBy;
	lines.push(`- 回答者: ${login ?? `${platform}:${userId}`}`);
	lines.push(
		answer.delegated
			? "- agent に任せたか: 任せた（推奨案を選んだ扱い）"
			: "- agent に任せたか: 任せていない",
	);
	lines.push("");
	return lines.join("\n");
}

function askedBy(decision: DecisionRecord): string {
	switch (decision.origin) {
		case "issue-worker":
			return `worker の run ${decision.runId} が求めた判断に、スレッドで次のとおり回答がありました。`;
		case "ci-gate":
			return `CI Gate の run ${decision.runId} が自動修正を諦めたため判断を求めたところ、スレッドで次のとおり回答がありました。`;
		case "no-change":
			return `worker の run ${decision.runId} が何も変更せずに終わったため判断を求めたところ、スレッドで次のとおり回答がありました。`;
		case "stuck-pr":
			return `CI Gate がこの PR を人の手に委ねたため判断を求めたところ、スレッドで次のとおり回答がありました。`;
	}
}

const NEXT: Record<ReturnType<typeof resumeAction>, string> = {
	relabel: "これを前提に続けてください。",
	unlabel: "この PR は手元で引き取るため、worker は再開しません。",
	close: "やることが残っていないため、この Issue を閉じます。",
	refix: "これを前提に、自動修正とコンフリクトの解消をやり直してください。",
};

// A heading or list item ends at a newline, so text that goes into one is kept on one line.
function oneLine(text: string): string {
	return text.replace(/\s*\n\s*/g, " ").trim();
}

// Free text may span lines; indenting the continuation keeps it inside its list item.
function indent(text: string): string {
	return text.trim().replace(/\n/g, "\n  ");
}
