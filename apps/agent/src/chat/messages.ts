import { dictionary } from "../i18n/locale";

/**
 * What `ChatIngress` itself posts to a thread, rather than the thread's Agent: the reply to a turn that could not
 * be handled, the notice that what was meant for the user alone did not reach them, and the note on a screenshots
 * post whose images could not be read, and the answers to the leave command.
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
	},
});
