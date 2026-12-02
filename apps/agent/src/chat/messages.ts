import { dictionary } from "../i18n/locale";

/**
 * What `ChatIngress` itself posts to a thread, rather than the thread's Agent: the reply to a turn that could not
 * be handled, the notice that what was meant for the user alone did not reach them, and the note on a screenshots
 * post whose images could not be read.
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
	},
	en: {
		turnFailed:
			"Something went wrong while handling this. Please try again in a while",
		privateDeliveryFailed:
			"Couldn't send you what was meant for you alone. Please ask again in a while",
		screenshotsUnavailable: "The images couldn't be shown",
	},
});
