import { dictionary } from "../i18n/locale";
import type { RepoName } from "../types";

/**
 * The words of the channels' bindings to repos in each language: the reasons a binding is missing or refused, and
 * the lines `link_channel` and `unlink_channel` post. The pull requests themselves are not here: they are written
 * in Japanese whatever the thread's language.
 *
 * @example
 *   channelWords(locale).invalidRepo(input.repo);
 */
export const channelWords = dictionary({
	ja: {
		notBound:
			"このチャンネルはまだ repo に紐付いていません。agent の管理者が「このチャンネルは owner/name で」と頼めば、紐付けの PR を出します",
		invalidRepo: (repo: string) =>
			`${JSON.stringify(repo)} は repo として読めませんでした。owner/name の形で指定してください`,
		alreadyBound: (repo: RepoName) =>
			`このチャンネルは設定ファイルで既に ${repo} に紐付いています。まだ効いていなければ、デプロイの後に効きます`,
		nothingToUnbind:
			"このチャンネルは設定ファイルでどの repo にも紐付いていないので、外す紐付けがありません。紐付けを外す PR を merge 済みなら、デプロイの後に外れます",
		bindingOpened: (input: {
			repo: RepoName;
			previous: RepoName | null;
			url: string;
		}) =>
			`このチャンネルの依頼の起票先を ${input.previous === null ? "" : `${input.previous} から `}${input.repo} にする PR を開きました。merge してデプロイされると有効になります: ${input.url}`,
		unbindingOpened: (input: { previous: RepoName; url: string }) =>
			`このチャンネルと ${input.previous} の紐付けを外す PR を開きました。merge してデプロイされると有効になります: ${input.url}`,
	},
	en: {
		notBound: `This channel is not bound to a repo yet. When one of the agent's admins asks "Use owner/name for this channel", I will open a pull request to bind it.`,
		invalidRepo: (repo) =>
			`${JSON.stringify(repo)} could not be read as a repo. Please give it as owner/name.`,
		alreadyBound: (repo) =>
			`This channel is already bound to ${repo} in the config file. If that is not in effect yet, it will be after the next deploy.`,
		nothingToUnbind:
			"This channel is not bound to any repo in the config file, so there is no binding to remove. If a pull request removing it has been merged, it will be removed after the next deploy.",
		bindingOpened: (input) =>
			`Opened a pull request to file this channel's requests to ${input.repo}${input.previous === null ? "" : ` instead of ${input.previous}`}. It takes effect once merged and deployed: ${input.url}`,
		unbindingOpened: (input) =>
			`Opened a pull request to unbind this channel from ${input.previous}. It takes effect once merged and deployed: ${input.url}`,
	},
});
