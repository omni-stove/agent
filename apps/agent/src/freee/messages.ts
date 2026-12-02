import { dictionary } from "../i18n/locale";

const JA_ASK_AGAIN = "スレッドでもう一度「freee と連携して」と頼んでください";
const EN_ASK_AGAIN =
	'Please ask again in the thread with "Link my freee account".';

/**
 * The words of the freee link in each language: the pages the OAuth routes answer, the reasons a linked user's
 * freee session cannot be had, and what `connect_freee` tells the user.
 *
 * @example
 *   freeeWords(locale).linked(company.displayName);
 */
export const freeeWords = dictionary({
	ja: {
		pageTitle: "freee との連携",
		declined: `freee との連携を取りやめました。連携するときは${JA_ASK_AGAIN}`,
		failed: (error: string) =>
			`freee との連携ができませんでした（${error}）。${JA_ASK_AGAIN}`,
		noCode: `freee から認可コードが届きませんでした。${JA_ASK_AGAIN}`,
		otherBrowser: `連携を始めたのと別のブラウザで開かれたか、時間が経ちすぎました。${JA_ASK_AGAIN}`,
		codeExpired: `連携の手続きが期限切れになりました。${JA_ASK_AGAIN}`,
		exchangeUnavailable:
			"freee に接続できませんでした。しばらくしてからスレッドでもう一度頼んでください",
		exchangeRefused:
			"freee との連携に失敗しました。管理者に freee アプリの設定を確かめてもらってください",
		meUnavailable:
			"freee からアカウントの情報を読めませんでした。しばらくしてからスレッドでもう一度頼んでください",
		noCompany: `連携する事業所が選ばれませんでした。${JA_ASK_AGAIN}。同意画面では経費を申請する事業所を1つ選んでください`,
		unnamedCompany: (id: number) => `事業所 ${id}`,
		linked: (company: string) =>
			`freee の「${company}」と連携しました。スレッドに戻ってください`,
		pageNotConfigured: "freee との連携はまだ設定されていません",
		pageMisconfigured: "freee との連携の設定に問題があります",
		linkExpired: `リンクの期限（10分）が切れました。${JA_ASK_AGAIN}`,
		linkInvalid: `リンクが正しくありません。${JA_ASK_AGAIN}`,
		linkLost:
			"freee の連携が切れました。もう一度「freee と連携して」と頼んでください",
		notConfigured:
			"freee との連携はまだ設定されていません。管理者に freee アプリの設定を頼んでください",
		refreshUnavailable:
			"freee に接続できませんでした。しばらくしてからやり直してください",
		refreshRefused:
			"freee との連携の設定に問題があります。管理者に freee アプリの設定を確かめてもらってください",
		connectLink: (url: string) =>
			`freee と連携するには、10分以内に次のリンクを開き、経費を申請する事業所を選んで許可してください（あなた専用のリンクです。ほかの人に渡さないでください）\n${url}`,
		linkSent: "リンクをあなたにだけ送りました",
	},
	en: {
		pageTitle: "Linking freee",
		declined: `You cancelled linking your freee account. To link it, ask again in the thread with "Link my freee account".`,
		failed: (error) =>
			`Your freee account could not be linked (${error}). ${EN_ASK_AGAIN}`,
		noCode: `freee did not send an authorization code. ${EN_ASK_AGAIN}`,
		otherBrowser: `This page was opened in a different browser from the one that started linking, or too much time has passed. ${EN_ASK_AGAIN}`,
		codeExpired: `The linking request has expired. ${EN_ASK_AGAIN}`,
		exchangeUnavailable:
			"Could not reach freee. Please wait a while and ask again in the thread.",
		exchangeRefused:
			"Linking your freee account failed. Please ask an administrator to check the freee app settings.",
		meUnavailable:
			"Could not read your account from freee. Please wait a while and ask again in the thread.",
		noCompany:
			'No company was chosen. Please ask again in the thread with "Link my freee account", and choose the one company you file expenses to on the consent screen.',
		unnamedCompany: (id) => `Company ${id}`,
		linked: (company) =>
			`Your freee account is linked to "${company}". Please go back to the thread.`,
		pageNotConfigured: "Linking freee is not set up yet.",
		pageMisconfigured: "There is a problem with the freee link settings.",
		linkExpired: `This link has expired (links last 10 minutes). ${EN_ASK_AGAIN}`,
		linkInvalid: `This link is not valid. ${EN_ASK_AGAIN}`,
		linkLost:
			'Your freee account is no longer linked. Please ask again with "Link my freee account".',
		notConfigured:
			"Linking freee is not set up yet. Please ask an administrator to set up the freee app.",
		refreshUnavailable: "Could not reach freee. Please try again later.",
		refreshRefused:
			"There is a problem with the freee link settings. Please ask an administrator to check the freee app settings.",
		connectLink: (url) =>
			`To link your freee account, open this link within 10 minutes, choose the company you file expenses to, and allow access. The link is yours alone; do not share it with anyone.\n${url}`,
		linkSent: "I sent the link to you only.",
	},
});
