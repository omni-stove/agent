import { dictionary } from "../i18n/locale";
import type { RepoName } from "../types";
import type { InvestigatorResult } from "./types";

/** A requirement's verdict, as investigator-result.schema.json's `findings[].verdict`. */
export type InvestigatorVerdict =
	InvestigatorResult["findings"][number]["verdict"];

/**
 * The words of what is posted about a question asked of a repo's code: the answer's headings, the verdicts, why no
 * answer came, and what `ask_repo` tells and refuses, by the thread's language.
 *
 * @example
 *   investigationWords(locale).verdicts.supported;
 */
export const investigationWords = dictionary({
	ja: {
		answerHeading: (repo: RepoName) => `**${repo} のコードを調べた答え**`,
		findingsHeading: "**要件ごとの判定**",
		sourcesHeading: "**根拠**",
		findingSources: "根拠",
		verdicts: {
			supported: "対応済み",
			configurable: "設定で対応",
			needs_development: "開発が要る",
			unsupported: "対応できない",
		} satisfies Record<InvestigatorVerdict, string>,
		runLink: (runUrl: string) => `調べた run: ${runUrl}`,
		failed: (repo: RepoName, error: string, runUrl: string) =>
			`${repo} への質問に答えられませんでした（${error}）。run: ${runUrl}`,
		failedWithoutReason: (repo: RepoName, runUrl: string) =>
			`${repo} への質問に答えられませんでした。run: ${runUrl}`,
		timedOut: (repo: RepoName, minutes: number, runsUrl: string) =>
			`${repo} への質問は、${minutes} 分たっても答えが届かなかったので答えられませんでした。Actions の run を確かめてください: ${runsUrl}`,
		investigating: (repo: RepoName, runsUrl: string) =>
			`${repo} のコードを調べています。答えはこのスレッドに出します。Actions の run: ${runsUrl}`,
		noWorkflow: (repo: RepoName) =>
			`${repo} に investigator.yml がありません。omni-stove/.github の install.sh --investigator で入れてください`,
		dispatchFailed: (reason: string) =>
			`investigator.yml を起動できませんでした（${reason}）。もう一度試してください`,
		questionMissing: "question に調べたいことを書いてください",
		questionTooLong: (max: number) =>
			`question は ${max} 文字までにしてください`,
	},
	en: {
		answerHeading: (repo) => `**What the code of ${repo} says**`,
		findingsHeading: "**Requirement by requirement**",
		sourcesHeading: "**Sources**",
		findingSources: "Sources",
		verdicts: {
			supported: "Supported",
			configurable: "Configurable",
			needs_development: "Needs development",
			unsupported: "Not supported",
		},
		runLink: (runUrl) => `Run: ${runUrl}`,
		failed: (repo, error, runUrl) =>
			`The question about ${repo} could not be answered (${error}). Run: ${runUrl}`,
		failedWithoutReason: (repo, runUrl) =>
			`The question about ${repo} could not be answered. Run: ${runUrl}`,
		timedOut: (repo, minutes, runsUrl) =>
			`No answer to the question about ${repo} came within ${minutes} minutes, so it could not be answered. Check the Actions runs: ${runsUrl}`,
		investigating: (repo, runsUrl) =>
			`Looking into the code of ${repo}. The answer comes to this thread. Actions runs: ${runsUrl}`,
		noWorkflow: (repo) =>
			`${repo} has no investigator.yml. Add it with install.sh --investigator of omni-stove/.github.`,
		dispatchFailed: (reason) =>
			`investigator.yml could not be started (${reason}). Try again.`,
		questionMissing: "Write what to look into in question.",
		questionTooLong: (max) => `question must be at most ${max} characters.`,
	},
});
