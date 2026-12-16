import { dictionary } from "../i18n/locale";

/**
 * The words posted for a turn asked through the API, in the language of its token: the post that opens its thread,
 * and what is replied there when the run found nothing to tell or failed. `prompt` is the request, already made
 * safe to post.
 *
 * @example
 *   turnApiWords(token.locale).request(name, prompt);
 */
export const turnApiWords = dictionary({
	ja: {
		request: (name: string, prompt: string) =>
			`API トークン「${name}」から次の依頼を受けました。このスレッドで調べて答えます。\n\n${quote(prompt)}`,
		nothingToTell: "調べましたが、お伝えすることはありませんでした",
		failed:
			"この依頼を調べている途中で失敗しました。時間をおいて、もう一度依頼してください",
	},
	en: {
		request: (name, prompt) =>
			`Received the following request from the API token "${name}". The answer follows in this thread.\n\n${quote(prompt)}`,
		nothingToTell: "Looked into it, but found nothing to tell",
		failed: "Looking into this request failed. Please ask again after a while",
	},
});

function quote(text: string): string {
	return text
		.split("\n")
		.map((line) => `> ${line}`)
		.join("\n");
}
