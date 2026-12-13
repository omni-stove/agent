import { dictionary } from "../i18n/locale";

/**
 * The reasons {@link DesignDecisions} refuses a non-goal with, by the thread's language. What is written to
 * GitHub (the file, the commit message, the PR's title and body) is not here: it stays in Japanese, as the file
 * it goes into is.
 *
 * @example
 *   nonGoalWords(locale).blankHeading;
 */
export const nonGoalWords = dictionary({
	ja: {
		blankHeading: "見出しが空です",
		headingNotOneLine: "見出しは 1 行で書いてください",
		headingLevel:
			"見出しは ## の見出しの文字だけを渡してください（# を付けない）",
		lineNotOneLine: "non-goal は 1 行で書いてください",
		lineForm:
			"non-goal は「**〜しない。** 理由」の形で、太字の文の後に理由を書いてください",
		issueNumberInvalid: (issueNumber: number) =>
			`提案の Issue 番号 ${issueNumber} は正の整数ではありません`,
	},
	en: {
		blankHeading: "The heading is empty",
		headingNotOneLine: "Write the heading on one line",
		headingLevel: "Pass only the text of a ## heading (without any leading #)",
		lineNotOneLine: "Write the non-goal on one line",
		lineForm:
			"Write the non-goal as “**Do not ….** Reason”: a bold sentence followed by the reason",
		issueNumberInvalid: (issueNumber: number) =>
			`The proposal's issue number ${issueNumber} is not a positive integer`,
	},
});
