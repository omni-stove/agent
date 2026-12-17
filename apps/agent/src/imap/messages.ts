import { dictionary } from "../i18n/locale";

/** The mail services whose IMAP servers take an app password rather than the account's own password. */
export type AppPasswordService = "gmail" | "outlook" | "icloud" | "yahoo";

const JA_ASK_AGAIN = "スレッドでもう一度メールの連携を頼んでください";
const EN_ASK_AGAIN = "Please ask again in the thread to link your mailbox.";

/**
 * The words of the IMAP form in each language: its page, the reasons a mailbox is refused, and the app-password
 * guidance for the services that need one.
 *
 * @example
 *   imapWords(locale).hostPrivate;
 */
export const imapWords = dictionary({
	ja: {
		pageTitle: "メールボックス（IMAP）の連携",
		intro: (platform: string, name: string) =>
			`${platform}の${name}さんのアカウントに、IMAP のメールボックスを連携します。${name}さんご本人でなければ、このページを閉じてください。接続は TLS だけで、パスワードは暗号化して保存します`,
		hostLabel: "IMAP サーバー",
		portLabel: "ポート",
		usernameLabel: "ユーザー名",
		passwordLabel: "パスワード（アプリパスワード）",
		submit: "ログインを確かめて連携する",
		appPasswordNote:
			"Gmail・Outlook.com・iCloud・Yahoo! などは、ふだんのパスワードではなく、そのサービスで作ったアプリパスワードでないとログインできません",
		appPassword: {
			gmail:
				"Gmail は、Google アカウントで 2 段階認証を有効にし、https://myaccount.google.com/apppasswords で作ったアプリパスワードを入れてください。Gmail の設定で IMAP を有効にしておいてください",
			outlook:
				"Outlook.com は、Microsoft アカウントのセキュリティ設定（https://account.microsoft.com/security）で 2 段階認証を有効にし、作ったアプリパスワードを入れてください。IMAP でなく Microsoft との連携（Outlook）も使えます",
			icloud:
				"iCloud メールは、Apple アカウント（https://account.apple.com）の「サインインとセキュリティ」で作った App 用パスワードを入れてください",
			yahoo:
				"Yahoo! メールは、Yahoo のアカウントセキュリティ（https://login.yahoo.com/account/security）で作ったアプリパスワードを入れてください",
		} satisfies Record<AppPasswordService, string>,
		linked: (platform: string, name: string, host: string, username: string) =>
			`${platform}の${name}さんのアカウントに、${host} の ${username} のメールボックスを連携しました。スレッドに戻ってください`,
		hostInvalid:
			"IMAP サーバーの名前が正しくありません。imap.example.com のような名前だけを入れてください（https:// やポート番号は付けません）",
		hostLiteral:
			"IP アドレスは使えません。IMAP サーバーの名前（imap.example.com など）を入れてください",
		hostLocal:
			"社内やこの機械の中だけの名前（localhost・.local・.internal）は使えません。インターネットから引ける IMAP サーバーの名前を入れてください",
		hostNotAllowed: (host: string) =>
			`${host} は、この agent で連携できる IMAP サーバーに入っていません。管理者に IMAP_ALLOWED_HOSTS を確かめてもらってください`,
		hostNotFound: (host: string) =>
			`${host} という名前のサーバーが見つかりませんでした。名前を確かめてください`,
		hostPrivate: (host: string) =>
			`${host} はプライベートや予約済みのアドレスを指しているので使えません。インターネットに公開されている IMAP サーバーを入れてください`,
		hostLookupFailed:
			"IMAP サーバーの名前を引けませんでした。しばらくしてからもう一度送ってください",
		portInvalid: "ポートは 1〜65535 の数で入れてください（ふつうは 993）",
		usernameMissing: "ユーザー名を入れてください",
		passwordMissing: "パスワードを入れてください",
		tooLong: "入力が長すぎます",
		unreachable: (host: string, port: number) =>
			`${host} のポート ${port} に TLS でつながりませんでした。サーバーの名前とポートを確かめてください（IMAP over TLS はふつう 993）`,
		unauthorized:
			"ログインできませんでした。ユーザー名とパスワードを確かめてください",
		unauthorizedNeedsAppPassword: (guide: string) =>
			`ログインできませんでした。ユーザー名とパスワードを確かめてください。${guide}`,
		noInbox:
			"ログインはできましたが、受信トレイ（INBOX）を開けませんでした。このアカウントのメールボックスを確かめてください",
		notRegistered:
			"メールボックスを連携する前に、スレッドで GitHub のアカウントを登録してください",
		linkUsed: `このリンクはもう使われました。${JA_ASK_AGAIN}`,
		linkExpired: `リンクの期限（10分）が切れました。${JA_ASK_AGAIN}`,
		linkInvalid: `リンクが正しくありません。${JA_ASK_AGAIN}`,
		otherSite: "このページからでないと送れません",
		pageNotConfigured: "IMAP のメールボックスの連携はまだ設定されていません",
		pageMisconfigured:
			"IMAP のメールボックスの連携の設定に問題があります。管理者に IMAP_TOKEN_KEY を確かめてもらってください",
	},
	en: {
		pageTitle: "Linking a mailbox (IMAP)",
		intro: (platform, name) =>
			`This links an IMAP mailbox to ${name}'s account on ${platform}. If you are not ${name}, close this page. The connection is TLS only, and the password is stored encrypted.`,
		hostLabel: "IMAP server",
		portLabel: "Port",
		usernameLabel: "User name",
		passwordLabel: "Password (app password)",
		submit: "Check the sign-in and link",
		appPasswordNote:
			"Gmail, Outlook.com, iCloud, Yahoo! and others take an app password made on their site, not your usual password.",
		appPassword: {
			gmail:
				"For Gmail, turn on 2-Step Verification for your Google account and enter an app password made at https://myaccount.google.com/apppasswords. IMAP must be turned on in Gmail's settings.",
			outlook:
				"For Outlook.com, turn on two-step verification in your Microsoft account's security settings (https://account.microsoft.com/security) and enter an app password made there. You can also link Outlook through Microsoft instead of IMAP.",
			icloud:
				"For iCloud Mail, enter an app-specific password made under Sign-In and Security of your Apple Account (https://account.apple.com).",
			yahoo:
				"For Yahoo! Mail, enter an app password made in your Yahoo account security (https://login.yahoo.com/account/security).",
		},
		linked: (platform, name, host, username) =>
			`Linked the mailbox ${username} on ${host} to ${name}'s account on ${platform}. Please go back to the thread.`,
		hostInvalid:
			"The IMAP server's name is not valid. Enter a name alone, such as imap.example.com (no https:// and no port).",
		hostLiteral:
			"An IP address cannot be used. Enter the IMAP server's name, such as imap.example.com.",
		hostLocal:
			"Names that only work inside a network or on this machine (localhost, .local, .internal) cannot be used. Enter the name of an IMAP server reachable from the internet.",
		hostNotAllowed: (host) =>
			`${host} is not among the IMAP servers this agent may link. Please ask an administrator to check IMAP_ALLOWED_HOSTS.`,
		hostNotFound: (host) =>
			`No server named ${host} was found. Please check the name.`,
		hostPrivate: (host) =>
			`${host} points to a private or reserved address, so it cannot be used. Enter an IMAP server open to the internet.`,
		hostLookupFailed:
			"The IMAP server's name could not be looked up. Please wait a while and send it again.",
		portInvalid:
			"Enter the port as a number from 1 to 65535 (usually 993).",
		usernameMissing: "Enter the user name.",
		passwordMissing: "Enter the password.",
		tooLong: "The input is too long.",
		unreachable: (host, port) =>
			`Could not connect to ${host} on port ${port} over TLS. Please check the server's name and port (IMAP over TLS is usually 993).`,
		unauthorized:
			"Could not sign in. Please check the user name and password.",
		unauthorizedNeedsAppPassword: (guide) =>
			`Could not sign in. Please check the user name and password. ${guide}`,
		noInbox:
			"Signed in, but the inbox (INBOX) could not be opened. Please check the account's mailbox.",
		notRegistered:
			"Please register your GitHub account in the thread before linking a mailbox.",
		linkUsed: `This link has already been used. ${EN_ASK_AGAIN}`,
		linkExpired: `This link has expired (links last 10 minutes). ${EN_ASK_AGAIN}`,
		linkInvalid: `This link is not valid. ${EN_ASK_AGAIN}`,
		otherSite: "This form can only be sent from its own page.",
		pageNotConfigured: "Linking IMAP mailboxes is not set up yet.",
		pageMisconfigured:
			"There is a problem with the IMAP settings. Please ask an administrator to check IMAP_TOKEN_KEY.",
	},
});

// The IMAP servers of the services that refuse the account's own password over IMAP.
const APP_PASSWORD_HOSTS: Readonly<Record<string, AppPasswordService>> = {
	"imap.gmail.com": "gmail",
	"imap.googlemail.com": "gmail",
	"outlook.office365.com": "outlook",
	"imap-mail.outlook.com": "outlook",
	"imap.mail.me.com": "icloud",
	"imap.mail.yahoo.com": "yahoo",
	"export.imap.mail.yahoo.com": "yahoo",
};

/**
 * Tells which service `host` is the IMAP server of, when it is one that takes an app password, so that the form shows
 * how to make one.
 *
 * @param host A host in the form `checkImapHost` returns, or as typed.
 * @returns The service, or `null` for any other host.
 */
export function appPasswordServiceOf(host: string): AppPasswordService | null {
	return (
		APP_PASSWORD_HOSTS[host.trim().toLowerCase().replace(/\.+$/, "")] ?? null
	);
}
