import { dictionary } from "../../i18n/locale";
import type { RepoName } from "../../types";

/**
 * The words the conversation tool `proposal` shows: the one-line results posted to the thread and the reasons a
 * call is refused or failed (`ToolError`). What it writes to GitHub is not here: the proposer reads it, in Japanese.
 *
 * @example
 *   proposalToolWords(locale).adopted("acme/app", 12);
 */
export const proposalToolWords = dictionary({
	ja: {
		adopted: (repo: RepoName, issue: number) =>
			`${repo}#${issue} の提案を採用しました。計画を始めます`,
		rejected: (repo: RepoName, issue: number, url: string) =>
			`${repo}#${issue} の提案を不採用にしました。設計で採らなかった案に理由を 1 行足す PR を出しました: ${url}`,
		rejectedCommentFailed: (
			repo: RepoName,
			issue: number,
			url: string,
			reason: string,
		) =>
			`${repo}#${issue} の提案を不採用にし、設計で採らなかった案に理由を 1 行足す PR を出しました: ${url}。ただ、提案の Issue に理由をコメントできませんでした（${reason}）。PR を merge する前に、PR に書いた 1 行を Issue にコメントしてください`,
		rejectedAsRecorded: (repo: RepoName, issue: number) =>
			`${repo}#${issue} の提案を不採用にして閉じました。同じ理由が設計で採らなかった案にすでにあるので、PR は出していません`,
		rejectedAsRecordedCommentFailed: (
			repo: RepoName,
			issue: number,
			reason: string,
		) =>
			`${repo}#${issue} の提案を不採用にして閉じました。ただ、Issue に理由をコメントできませんでした（${reason}）。手で理由の 1 行を Issue にコメントしてください`,
		operationInvalid: (value: string) =>
			`operation は adopt・reject・list のどれかで指定してください: ${value}`,
		issueInvalid: (value: string) =>
			`issue は提案の Issue 番号（正の整数）で指定してください: ${value}`,
		notFound: (repo: RepoName, issue: number) =>
			`${repo}#${issue} の提案は見つかりません。このチャンネルの repo の提案の番号で指定してください`,
		adoptFailed: (reason: string) => `採用できませんでした（${reason}）`,
		changedMeanwhile: "提案の状態が途中で変わりました。もう一度呼んでください",
		lineMissing:
			"不採用の理由を「**〜しない。** 理由」の 1 行で line に指定してください",
		lineNotOneLine: "line は改行を含まない 1 行にしてください",
		lineForm:
			"line は「**〜しない。** 理由」の形にしてください（太字の文のあとに理由を続けます）",
		lineTooLong: (max: number) =>
			`line が長すぎます。${max} 文字以内にしてください`,
		headingMissing:
			"line を足す docs/design-decisions.md の見出しを heading に指定してください（同じ non-goal がすでにあるなら already_recorded を true にします）",
	},
	en: {
		adopted: (repo, issue) =>
			`Adopted the proposal ${repo}#${issue}. Planning starts.`,
		rejected: (repo, issue, url) =>
			`Rejected the proposal ${repo}#${issue}, and opened a pull request that adds the reason to the design decisions not taken: ${url}`,
		rejectedCommentFailed: (repo, issue, url, reason) =>
			`Rejected the proposal ${repo}#${issue}, and opened a pull request that adds the reason to the design decisions not taken: ${url}. The reason could not be commented on the proposal's issue, though (${reason}). Before merging the pull request, comment its line on the issue.`,
		rejectedAsRecorded: (repo, issue) =>
			`Rejected and closed the proposal ${repo}#${issue}. The same reason is already among the design decisions not taken, so no pull request was opened.`,
		rejectedAsRecordedCommentFailed: (repo, issue, reason) =>
			`Rejected and closed the proposal ${repo}#${issue}. The reason could not be commented on the issue, though (${reason}). Comment the reason's line on the issue by hand.`,
		operationInvalid: (value) =>
			`Give operation as adopt, reject or list: ${value}`,
		issueInvalid: (value) =>
			`Give issue as the number of the proposal's issue (a positive integer): ${value}`,
		notFound: (repo, issue) =>
			`There is no proposal ${repo}#${issue}. Give the number of a proposal of this channel's repo.`,
		adoptFailed: (reason) => `Could not adopt it (${reason}).`,
		changedMeanwhile:
			"The proposal changed while this was being done. Call again.",
		lineMissing:
			"Give the reason for the rejection in line, as one line of the form `**〜しない。** reason`.",
		lineNotOneLine: "Give line as one line, without line breaks.",
		lineForm:
			"Write line as `**〜しない。** reason`: a bold statement followed by the reason.",
		lineTooLong: (max) => `line is too long. Keep it within ${max} characters.`,
		headingMissing:
			"Give in heading the heading of docs/design-decisions.md to add line under (or set already_recorded to true if the same non-goal is already there).",
	},
});
