import { dictionary } from "../../i18n/locale";

/**
 * The words of `file_issue`: the reasons it refuses the input (`ToolError`), the footer it appends to the issue's
 * body, and the `reply` it posts.
 *
 * @example
 *   fileIssueWords(locale).filed(issue.number, issue.url);
 */
export const fileIssueWords = dictionary({
	ja: {
		emptyTitle: "Issue のタイトルが空です",
		titleTooLong: (max: number) =>
			`Issue のタイトルが長すぎます。${max} 文字以内にしてください`,
		emptyBody: "Issue の本文が空です",
		unboundChannel:
			"このチャンネルは repo に紐付いていないので、Issue を起票できません。管理者に「このチャンネルは owner/name で」と紐付けを頼んでください",
		footerHeading: "## 起票の経緯",
		threadLine: (url: string) => `- スレッド: ${url}`,
		requesterLine: (login: string) => `- 依頼者: ${login}`,
		filed: (repo: string, issueNumber: number, url: string) =>
			`${repo}#${issueNumber} を起票しました（計画も実装も始めていません）: ${url}`,
	},
	en: {
		emptyTitle: "The issue title is empty",
		titleTooLong: (max) =>
			`The issue title is too long. Keep it within ${max} characters`,
		emptyBody: "The issue body is empty",
		unboundChannel:
			'This channel is not bound to a repo, so no issue can be filed. Ask an admin to bind it ("Use owner/name for this channel")',
		footerHeading: "## Where this came from",
		threadLine: (url) => `- Thread: ${url}`,
		requesterLine: (login) => `- Requested by: ${login}`,
		filed: (repo, issueNumber, url) =>
			`Filed ${repo}#${issueNumber} (no planning or implementation has started): ${url}`,
	},
});
