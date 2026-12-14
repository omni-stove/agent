import { dictionary } from "../../i18n/locale";
import type { RepoName } from "../../types";

/**
 * The words the conversation tool `release_demo` shows: the one-line results posted to the thread and the reasons a
 * call is refused or failed (`ToolError`).
 *
 * @example
 *   releaseDemoToolWords(locale).created("acme/app");
 */
export const releaseDemoToolWords = dictionary({
	ja: {
		created: (repo: RepoName) =>
			`${repo} のデモ動画を作り始めました。下書きができたら、このチャンネルにカードが届きます`,
		publishing: (version: string) =>
			`${version} のデモ動画を公開しています。終わったらカードのスレッドに URL を出します`,
		remaking: (version: string) =>
			`${version} のデモ動画を作り直しています。できたらカードのスレッドに新しい下書きを出します`,
		discarding: (version: string) =>
			`${version} のデモ動画は出さないことにしました。下書きを消します`,
		operationInvalid: (value: string) =>
			`operation ${value} は list・create・publish・remake・discard のどれかにしてください`,
		draftMissing:
			"どの下書きか分かりません。draft_id に list の draft_id を渡してください",
		draftInvalid: (value: string) =>
			`draft_id ${value} は 32 桁の 16 進ではありません。list の draft_id を渡してください`,
		notFound: (repo: RepoName, draftId: string) =>
			`${repo} のデモ動画に下書き ${draftId} はありません。list で確かめてください`,
		instructionsMissing:
			"remake には instructions に直したいところを渡してください",
		instructionsTooLong: (max: number) =>
			`instructions は ${max} 文字までにしてください`,
		refInvalid: (field: string, value: string) =>
			`${field} ${value} はコミットの SHA かタグにしてください`,
		changedMeanwhile:
			"この下書きは、ほかの操作で途中まで進んだあと元に戻りました。もう一度呼んでください",
	},
	en: {
		created: (repo) =>
			`Started making the demo video of ${repo}. Its card comes to this channel once the draft is ready.`,
		publishing: (version) =>
			`Publishing the demo video of ${version}. Its URL goes to the card's thread when done.`,
		remaking: (version) =>
			`Remaking the demo video of ${version}. The new draft goes to the card's thread when ready.`,
		discarding: (version) =>
			`The demo video of ${version} will not be published. Deleting the draft.`,
		operationInvalid: (value) =>
			`operation ${value} must be one of list, create, publish, remake and discard.`,
		draftMissing:
			"Which draft is not clear. Pass the draft_id that list returns.",
		draftInvalid: (value) =>
			`draft_id ${value} is not 32 hex digits. Pass the draft_id that list returns.`,
		notFound: (repo, draftId) =>
			`${repo} has no demo draft ${draftId}. Check it with list.`,
		instructionsMissing: "remake needs what to change in instructions.",
		instructionsTooLong: (max) =>
			`instructions must be at most ${max} characters.`,
		refInvalid: (field, value) =>
			`${field} ${value} must be a commit SHA or a tag.`,
		changedMeanwhile:
			"Another operation moved this draft and then took it back. Call again.",
	},
});
