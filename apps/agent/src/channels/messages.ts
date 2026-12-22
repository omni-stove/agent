import { dictionary } from "../i18n/locale";
import type { RepoName } from "../types";

/**
 * The words of the channels' bindings to repos in each language: the reasons a binding is missing or refused, and
 * the lines `channel_binding` posts.
 *
 * @example
 *   channelWords(locale).invalidRepo(input.repo);
 */
export const channelWords = dictionary({
	ja: {
		notBound:
			"このチャンネルはまだ repo に紐付いていません。agent の管理者が「このチャンネルは owner/name で」と頼めば紐付けます",
		invalidRepo: (repo: string) =>
			`${JSON.stringify(repo)} は repo として読めませんでした。owner/name の形で指定してください`,
		alreadyBound: (repo: RepoName) =>
			`このチャンネルは既に ${repo} に紐付いています`,
		nothingToUnbind:
			"このチャンネルはどの repo にも紐付いていないので、外す紐付けがありません",
		bound: (input: { repo: RepoName; previous: RepoName | null }) =>
			`このチャンネルの依頼の起票先を ${input.previous === null ? "" : `${input.previous} から `}${input.repo} にしました`,
		unbound: (input: { previous: RepoName }) =>
			`このチャンネルと ${input.previous} の紐付けを外しました。以後このチャンネルの依頼は起票されません`,
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
	},
	en: {
		notBound: `This channel is not bound to a repo yet. When one of the agent's admins asks "Use owner/name for this channel", I will bind it.`,
		invalidRepo: (repo) =>
			`${JSON.stringify(repo)} could not be read as a repo. Please give it as owner/name.`,
		alreadyBound: (repo) => `This channel is already bound to ${repo}.`,
		nothingToUnbind:
			"This channel is not bound to any repo, so there is no binding to remove.",
		bound: (input) =>
			`This channel's requests are now filed to ${input.repo}${input.previous === null ? "" : ` instead of ${input.previous}`}.`,
		unbound: (input) =>
			`Unbound this channel from ${input.previous}. Requests in this channel are no longer filed.`,
		unknownOperation: (given, operations) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
	},
});
