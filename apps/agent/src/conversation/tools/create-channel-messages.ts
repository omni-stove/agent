import type { NameProblem } from "../../channels/create";
import { dictionary } from "../../i18n/locale";

/** The channel named in a line, with its link. */
interface Named {
	name: string;
	url: string;
}

/**
 * The lines `create_channel` posts, and the reasons it refuses (`ToolError`).
 *
 * @example
 *   createChannelWords(locale).created(channel);
 */
export const createChannelWords = dictionary({
	ja: {
		created: (channel: Named) =>
			`公開チャンネル #${channel.name} を作り、招待しました: ${channel.url}`,
		createdForEveryone: (channel: Named) =>
			`公開チャンネル #${channel.name} を作りました。サーバーの全員が見られます: ${channel.url}`,
		inviteFailed: (channel: Named) =>
			`公開チャンネル #${channel.name} を作りましたが、あなたを招待できませんでした。チャンネルを開いて参加してください: ${channel.url}`,
		inviteMissingScope: (channel: Named & { scope: string }) =>
			`公開チャンネル #${channel.name} を作りましたが、agent の Slack アプリに scope ${channel.scope} が無いため、あなたを招待できませんでした。チャンネルを開いて参加してください: ${channel.url}`,
		inviteUnknown: (channel: Named) =>
			`公開チャンネル #${channel.name} を作りましたが、あなたを招待できたか分かりませんでした。チャンネルを開いて、入っていなければ参加してください: ${channel.url}`,
		exists: (channel: Named) =>
			`公開チャンネル #${channel.name} は既にあるので、作っていません: ${channel.url}`,
		archived: (channel: Named) =>
			`公開チャンネル #${channel.name} は既にありますが、アーカイブされています。作っていません。使うならアーカイブを戻してください: ${channel.url}`,
		taken: (name: string) =>
			`#${name} という名前のチャンネルは作れません。別の名前を教えてください`,
		invalidName: (input: {
			name: string;
			problem: NameProblem;
			max: number;
		}) => {
			switch (input.problem) {
				case "empty":
					return "チャンネルの名前が空です。作るチャンネルの名前を教えてください";
				case "too_long":
					return `チャンネルの名前は ${input.max} 文字までです。短い名前を教えてください`;
				case "spaces":
					return `チャンネルの名前に空白は使えません。空白の代わりに - か _ を使った名前（例: ${input.name.replace(/\s+/gu, "-")}）を教えてください`;
				case "uppercase":
					return `チャンネルの名前に大文字は使えません。小文字にした名前（例: ${input.name.toLowerCase()}）でよいか教えてください`;
				case "characters":
					return "チャンネルの名前に使えるのは、小文字・数字・ひらがななどの文字と - と _ だけです。記号や . を除いた名前を教えてください";
			}
		},
		unsupported:
			"Teams のチャンネルは作れません。Slack か Discord で頼んでください",
		missingScope: (scope: string) =>
			`agent の Slack アプリに scope ${scope} が無いため、チャンネルを作れません。Slack アプリの管理者に ${scope} を足してもらってください`,
		missingPermission:
			"agent の bot に Discord サーバーの「チャンネルの管理」権限が無いため、チャンネルを作れません。サーバーの管理者に権限を足してもらってください",
		restricted:
			"このワークスペースの設定で、agent はチャンネルを作れません。Slack の管理者に設定を確かめてもらってください",
		failed:
			"チャンネルを作れませんでした。何も作っていません。しばらくしてからやり直してください",
		unknown: (name: string) =>
			`#${name} を作れたか分かりませんでした。作り直してはいません。もう一度頼む前に、#${name} ができているか確かめてください`,
	},
	en: {
		created: (channel) =>
			`Created the public channel #${channel.name} and invited you: ${channel.url}`,
		createdForEveryone: (channel) =>
			`Created the public channel #${channel.name}. Everyone in the server can see it: ${channel.url}`,
		inviteFailed: (channel) =>
			`Created the public channel #${channel.name}, but couldn't invite you. Open the channel and join it: ${channel.url}`,
		inviteMissingScope: (channel) =>
			`Created the public channel #${channel.name}, but couldn't invite you because the agent's Slack app lacks the scope ${channel.scope}. Open the channel and join it: ${channel.url}`,
		inviteUnknown: (channel) =>
			`Created the public channel #${channel.name}, but couldn't tell whether you were invited. Open the channel and join it if you're not in it: ${channel.url}`,
		exists: (channel) =>
			`The public channel #${channel.name} already exists, so I didn't create one: ${channel.url}`,
		archived: (channel) =>
			`The public channel #${channel.name} already exists but is archived, so I didn't create one. Unarchive it to use it: ${channel.url}`,
		taken: (name) =>
			`A channel named #${name} can't be created. Tell me another name.`,
		invalidName: (input) => {
			switch (input.problem) {
				case "empty":
					return "The channel name is empty. Tell me the name of the channel to create.";
				case "too_long":
					return `A channel name can be at most ${input.max} characters. Tell me a shorter name.`;
				case "spaces":
					return `A channel name can't have spaces. Tell me a name with - or _ instead (e.g. ${input.name.replace(/\s+/gu, "-")}).`;
				case "uppercase":
					return `A channel name can't have uppercase letters. Tell me whether the lowercase name (e.g. ${input.name.toLowerCase()}) is fine.`;
				case "characters":
					return "A channel name can only have lowercase letters, digits and other letters, - and _. Tell me a name without symbols or periods.";
			}
		},
		unsupported:
			"Teams channels can't be created. Ask on Slack or Discord instead.",
		missingScope: (scope) =>
			`The agent's Slack app lacks the scope ${scope}, so it can't create channels. Ask an admin of the Slack app to add ${scope}.`,
		missingPermission:
			"The agent's bot lacks the Manage Channels permission in the Discord server, so it can't create channels. Ask an admin of the server to grant it.",
		restricted:
			"This workspace's settings keep the agent from creating channels. Ask a Slack admin to check the settings.",
		failed:
			"Couldn't create the channel. Nothing was created. Try again in a while.",
		unknown: (name) =>
			`Couldn't tell whether #${name} was created, and didn't try again. Check whether #${name} exists before asking again.`,
	},
});
