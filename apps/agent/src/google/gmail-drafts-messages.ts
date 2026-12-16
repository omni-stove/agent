import { dictionary } from "../i18n/locale";
import type { GmailDraftsFailure } from "./gmail-drafts";

/**
 * The words of the conversation tool `gmail` (`find`, `draft_reply` and `answer`): what it posts to the thread, which
 * names only subjects and the draft's link since the thread may be in a public channel, and the reasons a call is
 * refused: an unknown operation, a missing or too long input, and one per `GmailDraftsFailure`.
 *
 * @example
 *   gmailDraftsWords(locale).failure.composeScopeMissing;
 */
export const gmailDraftsWords = dictionary({
	ja: {
		found: (subjects: readonly string[]) =>
			`メールが ${subjects.length} 件見つかりました\n${subjects.map((subject, index) => `${index + 1}. ${subject || "（件名なし）"}`).join("\n")}`,
		nothingFound: "条件に合うメールは見つかりませんでした",
		drafted: (subject: string, url: string) =>
			`返信を下書きに保存しました（まだ送っていません）。Gmail で確かめてから送ってください\n件名: ${subject || "（件名なし）"}\n${url}`,
		emptyQuery: "Gmail の検索式が空です",
		queryTooLong: (max: number) =>
			`Gmail の検索式は ${max} 文字までにしてください`,
		emptyBody: "返信の本文が空です",
		bodyTooLong: (max: number) => `返信の本文は ${max} 文字までにしてください`,
		operationInvalid: (value: string) =>
			`operation は find・draft_reply のどちらかで指定してください: ${value}`,
		operationInvalidWithAnswer: (value: string) =>
			`operation は find・draft_reply・answer のどれかで指定してください: ${value}`,
		answering: (repo: string) =>
			`このメールへの返信を考えます。必要なら ${repo} のコードを調べ、返信を Gmail の下書きに保存します（送りはしません）。進みぐあいはこのチャンネルに投稿します`,
		alreadyAnswering:
			"このメールへの返信はもう進めています。終わるまでお待ちください",
		failure: {
			notLinked:
				"Gmail を使うには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください",
			readScopeMissing:
				"Gmail を読む権限がありません。もう一度「Google と連携して」と頼み、Gmail の閲覧も許可してください",
			composeScopeMissing:
				"Gmail に下書きを作る権限がありません。もう一度「Google と連携して」と頼み、Gmail の下書きの作成も許可してください",
			messageNotFound:
				"返信するメールが見つかりませんでした。もう一度メールを探してからやり直してください",
			unauthorized:
				"Google の認証が通りませんでした。もう一度「Google と連携して」と頼んで Google アカウントを紐付け直してください",
			rateLimited:
				"Google の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
			apiDisabled:
				"Google Cloud のプロジェクトで Gmail API が有効になっていません。管理者に Gmail API を有効にしてもらってください",
			unreachable:
				"Google に接続できませんでした。しばらくしてからやり直してください",
			failed: "Gmail でエラーが起きました。しばらくしてからやり直してください",
		} satisfies Record<GmailDraftsFailure, string>,
	},
	en: {
		found: (subjects) =>
			`Found ${subjects.length} ${subjects.length === 1 ? "email" : "emails"}\n${subjects.map((subject, index) => `${index + 1}. ${subject || "(no subject)"}`).join("\n")}`,
		nothingFound: "No email matches the search",
		drafted: (subject, url) =>
			`Saved the reply as a draft (not sent yet). Check it in Gmail before sending\nSubject: ${subject || "(no subject)"}\n${url}`,
		emptyQuery: "The Gmail search is empty",
		queryTooLong: (max) => `Keep the Gmail search to ${max} characters`,
		emptyBody: "The reply has no text",
		bodyTooLong: (max) => `Keep the reply to ${max} characters`,
		operationInvalid: (value) =>
			`Give the operation as find or draft_reply: ${value}`,
		operationInvalidWithAnswer: (value) =>
			`Give the operation as find, draft_reply or answer: ${value}`,
		answering: (repo) =>
			`I'll work out a reply to this email: I'll look into ${repo}'s code if needed and save the reply as a Gmail draft (nothing is sent). I'll post how it goes in this channel`,
		alreadyAnswering:
			"A reply to this email is already under way. Please wait for it to finish",
		failure: {
			notLinked:
				'To use Gmail, first ask to "connect Google" and link your Google account',
			readScopeMissing:
				'There is no permission to read Gmail. Ask to "connect Google" again and allow reading Gmail too',
			composeScopeMissing:
				'There is no permission to create Gmail drafts. Ask to "connect Google" again and allow creating Gmail drafts too',
			messageNotFound:
				"The email to reply to wasn't found. Search for it again and retry",
			unauthorized:
				'Google didn\'t accept the sign-in. Ask to "connect Google" again and link your Google account again',
			rateLimited:
				"The Google API's rate limit was reached. Try again in a while",
			apiDisabled:
				"The Gmail API isn't enabled in the Google Cloud project. Ask an administrator to enable the Gmail API",
			unreachable: "Couldn't connect to Google. Try again in a while",
			failed: "An error occurred at Gmail. Try again in a while",
		},
	},
});

/** The words of one locale; see {@link gmailDraftsWords}. */
export type GmailDraftsWords = ReturnType<typeof gmailDraftsWords>;
