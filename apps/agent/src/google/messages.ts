import { dictionary } from "../i18n/locale";

const JA_ASK_AGAIN = "スレッドでもう一度「Google と連携して」と頼んでください";
const EN_ASK_AGAIN =
	'Please ask again in the thread with "Link my Google account".';

/** Where a person removes the agent's access to their Google account, which ends every use of Google. */
export const GOOGLE_CONNECTIONS_URL =
	"https://myaccount.google.com/connections";

function orList(items: readonly string[]): string {
	return items.length < 2
		? items.join("")
		: `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

/**
 * The words of the Google link in each language: the pages the OAuth routes answer, the reasons a linked user's
 * access token cannot be had, and what `google_account` tells the user.
 *
 * @example
 *   googleWords(locale).linkExpired;
 */
export const googleWords = dictionary({
	ja: {
		pageTitle: "Google との連携",
		declined: `Google との連携を取りやめました。連携するときは${JA_ASK_AGAIN}`,
		failed: (error: string) =>
			`Google との連携ができませんでした（${error}）。${JA_ASK_AGAIN}`,
		noCode: `Google から認可コードが届きませんでした。${JA_ASK_AGAIN}`,
		otherBrowser: `連携を始めたのと別のブラウザで開かれたか、時間が経ちすぎました。${JA_ASK_AGAIN}`,
		codeExpired: `連携の手続きが期限切れになりました。${JA_ASK_AGAIN}`,
		exchangeUnavailable:
			"Google に接続できませんでした。しばらくしてからスレッドでもう一度頼んでください",
		exchangeRefused:
			"Google との連携に失敗しました。管理者に Google の OAuth クライアントの設定を確かめてもらってください",
		scopesMissing: `Google ドライブとスプレッドシートを読む権限が許可されませんでした。${JA_ASK_AGAIN}。同意画面ではすべての項目を許可してください`,
		confirm: (platform: string, name: string) =>
			`${platform}の${name}さんのアカウントに、これから選ぶ Google アカウントを連携します。${name}さんご本人でなければ、このページを閉じてください`,
		proceed: "Google アカウントを選ぶ",
		linked: (platform: string, name: string, email: string) =>
			`${platform}の${name}さんのアカウントに、Google アカウント ${email} を連携しました。スレッドに戻ってください`,
		linkUsed: `このリンクはもう使われました。${JA_ASK_AGAIN}`,
		pageNotConfigured: "Google との連携はまだ設定されていません",
		pageMisconfigured: "Google との連携の設定に問題があります",
		linkExpired: `リンクの期限（10分）が切れました。${JA_ASK_AGAIN}`,
		linkInvalid: `リンクが正しくありません。${JA_ASK_AGAIN}`,
		linkLost:
			"Google の連携が切れました。もう一度「Google と連携して」と頼んでください",
		readNotConfigured:
			"Google の資料を読む設定がまだありません。管理者に Google の OAuth クライアントの設定を頼んでください",
		tokenKeyBroken:
			"Google の連携の設定に問題があり、資料を読めませんでした。管理者に GOOGLE_TOKEN_KEY を確かめてもらってください",
		refreshUnavailable:
			"Google に接続できませんでした。しばらくしてからやり直してください",
		refreshRefused:
			"Google の連携の設定に問題があり、資料を読めませんでした。管理者に Google の OAuth クライアントを確かめてもらってください",
		connectNotConfigured:
			"Google との連携はまだ設定されていません。管理者に Google の OAuth クライアントの設定を頼んでください",
		connectLink: (url: string) =>
			`Google と連携するには、10分以内に次のリンクを開いて許可してください。メールも使うなら、同意画面で Gmail の閲覧と下書きの作成も許可してください（あなた専用の、1度だけ使えるリンクです。ほかの人に渡さないでください）\n${url}`,
		linkSent: "リンクをあなたにだけ送りました",
		disconnect: `Google の連携を外すには、${GOOGLE_CONNECTIONS_URL} を開き、agent のアクセスを削除してください。外すと、メール（Gmail）・カレンダー・Google ドライブやスプレッドシートの資料・ToDo など、Google を使う機能がすべて使えなくなります`,
		operationInvalid: (operations: readonly string[], value: string) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${value}`,
	},
	en: {
		pageTitle: "Linking Google",
		declined: `You cancelled linking your Google account. To link it, ask again in the thread with "Link my Google account".`,
		failed: (error) =>
			`Your Google account could not be linked (${error}). ${EN_ASK_AGAIN}`,
		noCode: `Google did not send an authorization code. ${EN_ASK_AGAIN}`,
		otherBrowser: `This page was opened in a different browser from the one that started linking, or too much time has passed. ${EN_ASK_AGAIN}`,
		codeExpired: `The linking request has expired. ${EN_ASK_AGAIN}`,
		exchangeUnavailable:
			"Could not reach Google. Please wait a while and ask again in the thread.",
		exchangeRefused:
			"Linking your Google account failed. Please ask an administrator to check the Google OAuth client settings.",
		scopesMissing:
			'Permission to read Google Drive and Sheets was not granted. Please ask again in the thread with "Link my Google account", and allow every item on the consent screen.',
		confirm: (platform, name) =>
			`This links the Google account you choose next to ${name}'s account on ${platform}. If you are not ${name}, close this page.`,
		proceed: "Choose a Google account",
		linked: (platform, name, email) =>
			`Linked the Google account ${email} to ${name}'s account on ${platform}. Please go back to the thread.`,
		linkUsed: `This link has already been used. ${EN_ASK_AGAIN}`,
		pageNotConfigured: "Linking Google is not set up yet.",
		pageMisconfigured: "There is a problem with the Google link settings.",
		linkExpired: `This link has expired (links last 10 minutes). ${EN_ASK_AGAIN}`,
		linkInvalid: `This link is not valid. ${EN_ASK_AGAIN}`,
		linkLost:
			'Your Google account is no longer linked. Please ask again with "Link my Google account".',
		readNotConfigured:
			"Reading Google materials is not set up yet. Please ask an administrator to set up the Google OAuth client.",
		tokenKeyBroken:
			"The material could not be read because of a problem with the Google link settings. Please ask an administrator to check GOOGLE_TOKEN_KEY.",
		refreshUnavailable: "Could not reach Google. Please try again later.",
		refreshRefused:
			"The material could not be read because of a problem with the Google link settings. Please ask an administrator to check the Google OAuth client.",
		connectNotConfigured:
			"Linking Google is not set up yet. Please ask an administrator to set up the Google OAuth client.",
		connectLink: (url) =>
			`To link your Google account, open this link within 10 minutes and allow access. To use mail as well, also allow reading Gmail and creating drafts on the consent screen. The link is yours alone and works once; do not share it with anyone.\n${url}`,
		linkSent: "I sent the link to you only.",
		disconnect: `To unlink your Google account, open ${GOOGLE_CONNECTIONS_URL} and remove the agent's access. Once it is removed, everything that uses Google stops working: mail (Gmail), the calendar, Google Drive and Sheets materials, tasks and the rest.`,
		operationInvalid: (operations, value) =>
			`Give the operation as ${orList(operations)}: ${value}`,
	},
});
