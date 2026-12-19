import { dictionary } from "../i18n/locale";

/**
 * What `ChatIngress` itself posts to a thread, rather than the thread's Agent: the reply to a turn that could not
 * be handled, the notice that what was meant for the user alone did not reach them, and the note on a screenshots
 * post whose images could not be read, the answers to the leave command, and what a slash command posts or tells its
 * user alone.
 *
 * @example
 *   chatWords(locale).turnFailed;
 */
export const chatWords = dictionary({
	ja: {
		turnFailed:
			"処理中にエラーが起きました。しばらくしてからもう一度お願いします",
		privateDeliveryFailed:
			"あなたにだけ見せる内容を送れませんでした。しばらくしてからもう一度頼んでください",
		screenshotsUnavailable: "画像を出せませんでした",
		left: "ここでの会話を追うのをやめます。また用があればメンションしてください",
		leaveFailed:
			"会話を追うのをやめられませんでした。しばらくしてからもう一度お願いします",
		commandPost: (user: string, command: string, text: string) =>
			`${user} さんの依頼: \`${command}\` ${text}`.trimEnd(),
		commandUsage: (command: string, example: string) =>
			`\`${command}\` のあとに内容を書いてください。例: \`${command} ${example}\``,
		commandElsewhere:
			"ここでは使えません。agent のいるチャンネルで使ってください",
		commandFailed:
			"このチャンネルに投稿できませんでした。agent がチャンネルに入っているか確かめて、もう一度お願いします",
	},
	en: {
		turnFailed:
			"Something went wrong while handling this. Please try again in a while",
		privateDeliveryFailed:
			"Couldn't send you what was meant for you alone. Please ask again in a while",
		screenshotsUnavailable: "The images couldn't be shown",
		left: "I'll stop following this conversation. Mention me when you need me again",
		leaveFailed:
			"Couldn't stop following this conversation. Please try again in a while",
		commandPost: (user, command, text) =>
			`Request from ${user}: \`${command}\` ${text}`.trimEnd(),
		commandUsage: (command, example) =>
			`Write what you want after \`${command}\`, e.g. \`${command} ${example}\``,
		commandElsewhere:
			"This doesn't work here. Use it in a channel the agent is in",
		commandFailed:
			"Couldn't post in this channel. Check that the agent is in it, then try again",
	},
});
