import type { DecisionRecord } from "../types";
import { resumesWorker } from "./ci-gate";

/** The heading of the comment that hands a decision back to the worker. */
export const DECISION_HEADING = "## 決めたこと";

/**
 * Builds the comment that writes a decided decision down on its PR (or issue) for the worker to resume from:
 * which run asked (issue-worker, or CI Gate that gave up its autofix), whether the worker resumes, what was
 * asked, what was chosen (or the free text), who decided and whether it was left to the agent.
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
	const asked =
		decision.origin === "ci-gate"
			? `CI Gate の run ${decision.runId} が自動修正を諦めたため判断を求めたところ、スレッドで次のとおり回答がありました。`
			: `worker の run ${decision.runId} が求めた判断に、スレッドで次のとおり回答がありました。`;
	const next = resumesWorker(decision)
		? "これを前提に続けてください。"
		: "この PR は手元で引き取るため、worker は再開しません。";
	const lines = [
		DECISION_HEADING,
		"",
		`${asked}${next}`,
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

// A heading or list item ends at a newline, so text that goes into one is kept on one line.
function oneLine(text: string): string {
	return text.replace(/\s*\n\s*/g, " ").trim();
}

// Free text may span lines; indenting the continuation keeps it inside its list item.
function indent(text: string): string {
	return text.trim().replace(/\n/g, "\n  ");
}
