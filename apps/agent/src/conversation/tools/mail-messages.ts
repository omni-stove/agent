import { gmailDraftsWords } from "../../google/gmail-drafts-messages";
import { dictionary } from "../../i18n/locale";
import type { MailboxFailure } from "../../mail-replies/errors";
import type { MailProvider } from "../../mail-replies/types";

const NAMES: Record<MailProvider, string> = {
	gmail: "Gmail",
	outlook: "Outlook",
	imap: "IMAP",
};

// What a person says to link each provider, as the conversation's prompt leads the model to `connect` on it.
const JA_ASK_CONNECT: Record<MailProvider, string> = {
	gmail: "「Gmail と連携して」",
	outlook: "「Outlook と連携して」",
	imap: "「IMAP のメールと連携して」",
};

const EN_ASK_CONNECT: Record<MailProvider, string> = {
	gmail: '"connect Gmail"',
	outlook: '"connect Outlook"',
	imap: '"connect my IMAP mail"',
};

// Where the person finds a draft the agent saved. A Latin name is set off by spaces in Japanese text.
const JA_DRAFTS: Record<MailProvider, string> = {
	gmail: " Gmail の下書き",
	outlook: " Outlook の下書き",
	imap: "メールボックスの下書きフォルダ",
};

const EN_DRAFTS: Record<MailProvider, string> = {
	gmail: "a Gmail draft",
	outlook: "an Outlook draft",
	imap: "a draft in your mailbox's drafts folder",
};

/** Where a person removes the agent's access to their Google account, which also ends every other use of Google. */
export const GOOGLE_CONNECTIONS_URL =
	"https://myaccount.google.com/connections";

const JA_FAILURES: Record<
	Exclude<MailProvider, "gmail">,
	Record<MailboxFailure, string>
> = {
	outlook: {
		notLinked: `Outlook を使うには、先に${JA_ASK_CONNECT.outlook}と頼んで Microsoft アカウントを紐付けてください`,
		readScopeMissing: `Outlook のメールを読む権限がありません。もう一度${JA_ASK_CONNECT.outlook}と頼み、メールの読み書きを許可してください`,
		composeScopeMissing: `Outlook に下書きを作る権限がありません。もう一度${JA_ASK_CONNECT.outlook}と頼み、メールの読み書きを許可してください`,
		messageNotFound:
			"返信するメールが見つかりませんでした。もう一度メールを探してからやり直してください",
		unauthorized: `Microsoft の認証が通りませんでした。もう一度${JA_ASK_CONNECT.outlook}と頼んで Microsoft アカウントを紐付け直してください`,
		rateLimited:
			"Microsoft Graph の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
		apiDisabled:
			"Microsoft Graph でメールを使えませんでした。管理者に Entra のアプリの設定を確かめてもらってください",
		unreachable:
			"Microsoft に接続できませんでした。しばらくしてからやり直してください",
		failed: "Outlook でエラーが起きました。しばらくしてからやり直してください",
	},
	imap: {
		notLinked: `IMAP のメールボックスを使うには、先に${JA_ASK_CONNECT.imap}と頼んで、サーバーとパスワードを登録してください`,
		readScopeMissing:
			"IMAP のサーバーがメールの読み取りを許しませんでした。メールの設定を確かめてください",
		composeScopeMissing:
			"IMAP のサーバーが下書きの保存を許しませんでした。メールの設定と下書きフォルダを確かめてください",
		messageNotFound:
			"返信するメールが見つかりませんでした。もう一度メールを探してからやり直してください",
		unauthorized: `IMAP のサーバーにログインできませんでした。もう一度${JA_ASK_CONNECT.imap}と頼み、ユーザー名とパスワード（アプリパスワード）を登録し直してください`,
		rateLimited:
			"IMAP のサーバーに接続が多すぎると断られました。しばらくしてからやり直してください",
		apiDisabled:
			"IMAP のサーバーで IMAP が使えるようになっていません。メールの設定で IMAP を有効にしてください",
		unreachable:
			"IMAP のサーバーに接続できませんでした。しばらくしてからやり直してください",
		failed:
			"IMAP のサーバーでエラーが起きました。しばらくしてからやり直してください",
	},
};

const EN_FAILURES: typeof JA_FAILURES = {
	outlook: {
		notLinked: `To use Outlook, first ask to ${EN_ASK_CONNECT.outlook} and link your Microsoft account`,
		readScopeMissing: `There is no permission to read Outlook mail. Ask to ${EN_ASK_CONNECT.outlook} again and allow reading and writing mail`,
		composeScopeMissing: `There is no permission to create Outlook drafts. Ask to ${EN_ASK_CONNECT.outlook} again and allow reading and writing mail`,
		messageNotFound:
			"The email to reply to wasn't found. Search for it again and retry",
		unauthorized: `Microsoft didn't accept the sign-in. Ask to ${EN_ASK_CONNECT.outlook} again and link your Microsoft account again`,
		rateLimited:
			"Microsoft Graph's rate limit was reached. Try again in a while",
		apiDisabled:
			"Mail couldn't be used through Microsoft Graph. Ask an administrator to check the Entra app's settings",
		unreachable: "Couldn't connect to Microsoft. Try again in a while",
		failed: "An error occurred at Outlook. Try again in a while",
	},
	imap: {
		notLinked: `To use an IMAP mailbox, first ask to ${EN_ASK_CONNECT.imap} and register its server and password`,
		readScopeMissing:
			"The IMAP server didn't allow reading mail. Check your mail settings",
		composeScopeMissing:
			"The IMAP server didn't allow saving drafts. Check your mail settings and drafts folder",
		messageNotFound:
			"The email to reply to wasn't found. Search for it again and retry",
		unauthorized: `Couldn't sign in to the IMAP server. Ask to ${EN_ASK_CONNECT.imap} again and register the user name and password (an app password) again`,
		rateLimited:
			"The IMAP server refused too many connections. Try again in a while",
		apiDisabled:
			"IMAP isn't turned on for the mailbox. Turn on IMAP in your mail settings",
		unreachable: "Couldn't connect to the IMAP server. Try again in a while",
		failed: "An error occurred at the IMAP server. Try again in a while",
	},
};

/**
 * The words of the conversation tool `mail`: what it posts to the thread, which names only subjects and the draft's
 * link since the thread may be in a public channel, the questions it asks when the mailbox is unclear, the links to
 * connect a mailbox, and the reasons a call is refused. The reasons for Gmail are those `gmail` gave.
 *
 * @example
 *   mailWords(locale).failure("outlook", "composeScopeMissing");
 */
export const mailWords = dictionary({
	ja: {
		found: (subjects: readonly string[]) =>
			`メールが ${subjects.length} 件見つかりました\n${subjects.map((subject, index) => `${index + 1}. ${subject || "（件名なし）"}`).join("\n")}`,
		nothingFound: "条件に合うメールは見つかりませんでした",
		drafted: (provider: MailProvider, url: string) =>
			`返信を${JA_DRAFTS[provider]}に保存しました（まだ送っていません）。確かめてから送ってください\n${url}`,
		emptySearch:
			"探す条件がありません。差出人（from）・宛先（to）・件名（subject）・本文の言葉（text）・日数（days）のどれかを指定してください",
		textTooLong: (max: number) => `text は ${max} 文字までにしてください`,
		daysInvalid: (max: number) =>
			`days は 1 から ${max} までの整数で指定してください`,
		addressInvalid: (value: string) =>
			`${value} はメールアドレスでもドメインでもありません。from と to には tanaka@example.com か example.com の形で指定してください`,
		tooManyAddresses: (max: number) =>
			`from と to に指定できるアドレスとドメインは、それぞれ ${max} 個までです`,
		subjectTooLong: (max: number) => `subject は ${max} 文字までにしてください`,
		emptyBody: "返信の本文が空です",
		bodyTooLong: (max: number) => `返信の本文は ${max} 文字までにしてください`,
		messageMissing:
			"返信するメールが見つかりませんでした。もう一度メールを探してからやり直してください",
		threadMissing:
			"返信するメールのスレッド（thread_id）がありません。find が返した thread_id を指定してください",
		operationInvalid: (operations: readonly string[], value: string) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${value}`,
		mailboxInvalid: (value: string) =>
			`mailbox は gmail・outlook・imap のどれかで指定してください: ${value}`,
		providerInvalid: (value: string) =>
			`provider は gmail・outlook・imap のどれかで指定してください: ${value}`,
		chooseMailbox: (available: readonly MailProvider[]) =>
			`使えるメールボックスが ${available.length} つあります（${available.map((each) => NAMES[each]).join("・")}）。どれを使うか教えてください`,
		noMailbox: `連携しているメールボックスがありません。${JA_ASK_CONNECT.gmail}・${JA_ASK_CONNECT.outlook}・${JA_ASK_CONNECT.imap}のように頼んで、先にメールボックスを連携してください`,
		mailboxNotLinked: (
			provider: MailProvider,
			available: readonly MailProvider[],
		) =>
			`${NAMES[provider]} とはまだ連携していません。${JA_ASK_CONNECT[provider]}と頼んで連携してください${available.length === 0 ? "" : `（いま使えるのは ${available.map((each) => NAMES[each]).join("・")} です）`}`,
		connectLink: (provider: MailProvider, url: string) => {
			switch (provider) {
				case "gmail":
					return `Gmail と連携するには、次のリンクを開いて Google アカウントを選び、Gmail の閲覧と下書きの作成も許可してください（あなた専用の、1度だけ使えるリンクです。ほかの人に渡さないでください）\n${url}`;
				case "outlook":
					return `Outlook と連携するには、次のリンクを開いて Microsoft アカウントでサインインし、メールの読み書きを許可してください（あなた専用の、1度だけ使えるリンクです。ほかの人に渡さないでください）\n${url}`;
				case "imap":
					return `IMAP のメールボックスを登録するには、次のリンクを開いて、サーバー・ユーザー名・パスワード（アプリパスワード）を入力してください。パスワードはチャットに書かないでください（あなた専用の、1度だけ使えるリンクです。ほかの人に渡さないでください）\n${url}`;
			}
		},
		linkSent: "リンクをあなたにだけ送りました",
		connectNotConfigured: (provider: MailProvider) =>
			`${NAMES[provider]} との連携はまだ設定されていません。agent の管理者に設定を頼んでください`,
		disconnectGmail: `Gmail の連携だけを解除することはできません。Gmail は Google との連携で読んでいるので、解除するとカレンダーや Google ドライブの資料など、Google を使うほかの機能も使えなくなります。それでも解除するなら、${GOOGLE_CONNECTIONS_URL} を開き、agent のアクセスを削除してください`,
		disconnected: (provider: Exclude<MailProvider, "gmail">): string =>
			provider === "outlook"
				? "Outlook との連携を解除しました。保存していた Microsoft のトークンは消しました"
				: "IMAP のメールボックスの登録を解除しました。保存していたパスワードは消しました",
		notConnected: (provider: Exclude<MailProvider, "gmail">): string =>
			provider === "outlook"
				? "Outlook とは連携していません"
				: "IMAP のメールボックスは登録されていません",
		answering: (provider: MailProvider, repo: string) =>
			`このメールへの返信を考えます。必要なら ${repo} のコードを調べ、返信を${JA_DRAFTS[provider]}に保存します（送りはしません）。進みぐあいはこのチャンネルに投稿します`,
		alreadyAnswering:
			"このメールへの返信はもう進めています。終わるまでお待ちください",
		failure: (provider: MailProvider, kind: MailboxFailure) =>
			provider === "gmail"
				? gmailDraftsWords("ja").failure[kind]
				: JA_FAILURES[provider][kind],
	},
	en: {
		found: (subjects) =>
			`Found ${subjects.length} ${subjects.length === 1 ? "email" : "emails"}\n${subjects.map((subject, index) => `${index + 1}. ${subject || "(no subject)"}`).join("\n")}`,
		nothingFound: "No email matches the search",
		drafted: (provider, url) =>
			`Saved the reply as ${EN_DRAFTS[provider]} (not sent yet). Check it before sending\n${url}`,
		emptySearch:
			"Nothing to search for was given. Give a sender (from), a recipient (to), a subject (subject), words in the body (text) or a number of days (days)",
		textTooLong: (max) => `Keep text to ${max} characters`,
		daysInvalid: (max) => `Give days as a whole number from 1 to ${max}`,
		addressInvalid: (value) =>
			`${value} is neither an email address nor a domain. Give from and to as tanaka@example.com or example.com`,
		tooManyAddresses: (max) =>
			`Give up to ${max} addresses and domains in each of from and to`,
		subjectTooLong: (max) => `Keep subject to ${max} characters`,
		emptyBody: "The reply has no text",
		bodyTooLong: (max) => `Keep the reply to ${max} characters`,
		messageMissing:
			"The email to reply to wasn't found. Search for it again and retry",
		threadMissing:
			"The thread of the email to reply to (thread_id) is missing. Give the thread_id that find returned",
		operationInvalid: (operations, value) =>
			`Give the operation as ${operations.slice(0, -1).join(", ")} or ${operations.at(-1)}: ${value}`,
		mailboxInvalid: (value) =>
			`Give the mailbox as gmail, outlook or imap: ${value}`,
		providerInvalid: (value) =>
			`Give the provider as gmail, outlook or imap: ${value}`,
		chooseMailbox: (available) =>
			`You have ${available.length} mailboxes you can use (${available.map((each) => NAMES[each]).join(", ")}). Which one should I use?`,
		noMailbox: `No mailbox is linked. First link one by asking to ${EN_ASK_CONNECT.gmail}, ${EN_ASK_CONNECT.outlook} or ${EN_ASK_CONNECT.imap}`,
		mailboxNotLinked: (provider, available) =>
			`${NAMES[provider]} isn't linked yet. Ask to ${EN_ASK_CONNECT[provider]} to link it${available.length === 0 ? "" : ` (you can use ${available.map((each) => NAMES[each]).join(", ")} now)`}`,
		connectLink: (provider, url) => {
			switch (provider) {
				case "gmail":
					return `To link Gmail, open this link, choose your Google account, and allow reading Gmail and creating drafts too. The link is yours alone and works once; do not share it with anyone.\n${url}`;
				case "outlook":
					return `To link Outlook, open this link, sign in with your Microsoft account, and allow reading and writing mail. The link is yours alone and works once; do not share it with anyone.\n${url}`;
				case "imap":
					return `To register an IMAP mailbox, open this link and enter the server, user name and password (an app password). Don't write the password in the chat. The link is yours alone and works once; do not share it with anyone.\n${url}`;
			}
		},
		linkSent: "I sent the link to you only.",
		connectNotConfigured: (provider) =>
			`Linking ${NAMES[provider]} isn't set up yet. Ask an administrator of the agent to set it up`,
		disconnectGmail: `Gmail can't be unlinked on its own. Gmail is read through the Google link, so removing it also stops everything else that uses Google, such as the calendar and Google Drive materials. To remove it anyway, open ${GOOGLE_CONNECTIONS_URL} and remove the agent's access`,
		disconnected: (provider) =>
			provider === "outlook"
				? "Unlinked Outlook. The Microsoft tokens that were kept are deleted"
				: "Removed the IMAP mailbox. The password that was kept is deleted",
		notConnected: (provider) =>
			provider === "outlook"
				? "Outlook isn't linked"
				: "No IMAP mailbox is registered",
		answering: (provider, repo) =>
			`I'll work out a reply to this email: I'll look into ${repo}'s code if needed and save the reply as ${EN_DRAFTS[provider]} (nothing is sent). I'll post how it goes in this channel`,
		alreadyAnswering:
			"A reply to this email is already under way. Please wait for it to finish",
		failure: (provider, kind) =>
			provider === "gmail"
				? gmailDraftsWords("en").failure[kind]
				: EN_FAILURES[provider][kind],
	},
});

/** The words of one locale; see {@link mailWords}. */
export type MailWords = ReturnType<typeof mailWords>;
