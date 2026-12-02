import { dictionary } from "../i18n/locale";

/**
 * The reasons a file attached to a post cannot be downloaded (`ThreadFileError`'s message), which the tools and
 * the turn's attachments relay to the thread. `name` is the file's name and `platform` the chat's (`Slack`,
 * `Discord`).
 *
 * @example
 *   threadFileWords(locale).tooLarge(file.name, 20);
 */
export const threadFileWords = dictionary({
	ja: {
		foreign: (name: string, platform: string) =>
			`「${name}」は ${platform} に上げられたファイルではないため読めません`,
		slackForbidden: (name: string) =>
			`「${name}」を Slack から読めませんでした。管理者に Slack アプリへ files:read の権限があるか確かめてもらってください`,
		discordForbidden: (name: string) =>
			`「${name}」を Discord から読めませんでした。ファイルのリンクの期限が切れているかもしれないので、もう一度上げてください`,
		unsupportedType: (name: string, mimeType: string) =>
			`「${name}」（${mimeType}）はこの用途には使えない種類のファイルです`,
		tooLarge: (name: string, megabytes: number) =>
			`「${name}」は大きすぎます。${megabytes} MB 以下のファイルにしてください`,
		unavailable: (name: string, platform: string) =>
			`「${name}」を ${platform} から取得できませんでした。しばらくしてからやり直してください`,
		notOnThisChat: (name: string) =>
			`「${name}」はこのチャットからは読めません`,
		teamsUnreadable: "Teams のチャンネルに添付されたファイルは読めません",
	},
	en: {
		foreign: (name: string, platform: string) =>
			`"${name}" wasn't uploaded to ${platform}, so it can't be read`,
		slackForbidden: (name: string) =>
			`Couldn't read "${name}" from Slack. Ask an administrator to check that the Slack app has the files:read permission`,
		discordForbidden: (name: string) =>
			`Couldn't read "${name}" from Discord. The file's link may have expired, so upload it again`,
		unsupportedType: (name: string, mimeType: string) =>
			`"${name}" (${mimeType}) is a kind of file that can't be used for this`,
		tooLarge: (name: string, megabytes: number) =>
			`"${name}" is too large. Use a file of ${megabytes} MB or less`,
		unavailable: (name: string, platform: string) =>
			`Couldn't get "${name}" from ${platform}. Try again in a while`,
		notOnThisChat: (name: string) => `"${name}" can't be read from this chat`,
		teamsUnreadable: "Files attached in a Teams channel can't be read",
	},
});

/** The words of one locale; see {@link threadFileWords}. */
export type ThreadFileWords = ReturnType<typeof threadFileWords>;
