import { dictionary } from "../i18n/locale";

const JA_ASK_AGAIN = "スレッドでもう一度「Outlook と連携して」と頼んでください";
const EN_ASK_AGAIN =
	'Please ask again in the thread with "Link my Outlook mailbox".';

/**
 * The words of the Outlook mailbox link in each language: the pages the Microsoft OAuth routes answer.
 *
 * @example
 *   microsoftMailWords(locale).declined;
 */
export const microsoftMailWords = dictionary({
	ja: {
		pageTitle: "Outlook との連携",
		declined: `Microsoft アカウントの連携を取りやめました（同意が拒否されました）。メールの読み取りと下書きの保存を許可しないと連携できません。連携するときは${JA_ASK_AGAIN}`,
		adminConsent: (clientId: string) =>
			`あなたの組織（Microsoft Entra のテナント）では、このアプリの利用に管理者の同意が要ります。組織の管理者に、Microsoft Entra 管理センターでアプリ（アプリケーション ID: ${clientId}）に「User.Read」と「Mail.ReadWrite」の同意を与えてもらってから、${JA_ASK_AGAIN}`,
		failed: (error: string) =>
			`Microsoft アカウントと連携できませんでした（${error}）。${JA_ASK_AGAIN}`,
		noCode: `Microsoft から認可コードが届きませんでした。${JA_ASK_AGAIN}`,
		otherBrowser: `連携を始めたのと別のブラウザで開かれたか、時間が経ちすぎました。${JA_ASK_AGAIN}`,
		codeExpired: `連携の手続きが期限切れになりました。${JA_ASK_AGAIN}`,
		signInAgain: `Microsoft からサインインのやり直しを求められました。${JA_ASK_AGAIN}`,
		exchangeUnavailable:
			"Microsoft に接続できませんでした。しばらくしてからスレッドでもう一度頼んでください",
		exchangeRefused:
			"Microsoft アカウントとの連携に失敗しました。管理者に Entra アプリの設定を確かめてもらってください",
		meUnavailable:
			"Microsoft からメールアドレスを読めませんでした。しばらくしてからスレッドでもう一度頼んでください",
		noMailbox:
			"この Microsoft アカウントにはメールボックス（メールアドレス）がありません。Outlook のメールボックスがあるアカウントで連携してください",
		scopesMissing: `メールの読み取りと下書きの保存（Mail.ReadWrite）が許可されませんでした。${JA_ASK_AGAIN}`,
		notRegistered:
			"Outlook と連携する前に、スレッドで GitHub のユーザー名を伝えて登録してください",
		confirm: (platform: string, name: string) =>
			`${platform}の${name}さんのアカウントに、これから選ぶ Microsoft アカウントの Outlook のメールボックスを連携します。メールを読み、返信の下書きを保存します（送信はしません）。${name}さんご本人でなければ、このページを閉じてください`,
		proceed: "Microsoft アカウントを選ぶ",
		linked: (platform: string, name: string, email: string) =>
			`${platform}の${name}さんのアカウントに、Outlook のメールボックス ${email} を連携しました。スレッドに戻ってください`,
		linkUsed: `このリンクはもう使われました。${JA_ASK_AGAIN}`,
		pageNotConfigured: "Outlook との連携はまだ設定されていません",
		pageMisconfigured: "Outlook との連携の設定に問題があります",
		linkExpired: `リンクの期限（10分）が切れました。${JA_ASK_AGAIN}`,
		linkInvalid: `リンクが正しくありません。${JA_ASK_AGAIN}`,
	},
	en: {
		pageTitle: "Linking Outlook",
		declined: `You cancelled linking your Microsoft account (consent was declined). It cannot be linked without allowing the agent to read your mail and save drafts. To link it, ask again in the thread with "Link my Outlook mailbox".`,
		adminConsent: (clientId) =>
			`Your organization (Microsoft Entra tenant) requires an administrator to consent to this app. Please ask an administrator of your organization to grant "User.Read" and "Mail.ReadWrite" to the app (application ID: ${clientId}) in the Microsoft Entra admin center, and then ask again in the thread with "Link my Outlook mailbox".`,
		failed: (error) =>
			`Your Microsoft account could not be linked (${error}). ${EN_ASK_AGAIN}`,
		noCode: `Microsoft did not send an authorization code. ${EN_ASK_AGAIN}`,
		otherBrowser: `This page was opened in a different browser from the one that started linking, or too much time has passed. ${EN_ASK_AGAIN}`,
		codeExpired: `The linking request has expired. ${EN_ASK_AGAIN}`,
		signInAgain: `Microsoft asked you to sign in again. ${EN_ASK_AGAIN}`,
		exchangeUnavailable:
			"Could not reach Microsoft. Please wait a while and ask again in the thread.",
		exchangeRefused:
			"Linking your Microsoft account failed. Please ask an administrator to check the Entra app settings.",
		meUnavailable:
			"Could not read your address from Microsoft. Please wait a while and ask again in the thread.",
		noMailbox:
			"This Microsoft account has no mailbox (email address). Please link an account that has an Outlook mailbox.",
		scopesMissing: `Reading mail and saving drafts (Mail.ReadWrite) was not allowed. ${EN_ASK_AGAIN}`,
		notRegistered:
			"Before linking Outlook, please tell me your GitHub username in the thread to register.",
		confirm: (platform, name) =>
			`This links the Outlook mailbox of the Microsoft account you choose next to ${name}'s account on ${platform}. The agent reads your mail and saves reply drafts (it sends nothing). If you are not ${name}, close this page.`,
		proceed: "Choose a Microsoft account",
		linked: (platform, name, email) =>
			`Linked the Outlook mailbox ${email} to ${name}'s account on ${platform}. Please go back to the thread.`,
		linkUsed: `This link has already been used. ${EN_ASK_AGAIN}`,
		pageNotConfigured: "Linking Outlook is not set up yet.",
		pageMisconfigured: "There is a problem with the Outlook link settings.",
		linkExpired: `This link has expired (links last 10 minutes). ${EN_ASK_AGAIN}`,
		linkInvalid: `This link is not valid. ${EN_ASK_AGAIN}`,
	},
});
