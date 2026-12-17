import { dictionary } from "../i18n/locale";
import type { GmailDraftsFailure } from "./gmail-drafts";

/**
 * The reasons a Gmail search or draft is refused, one per `GmailDraftsFailure`, which the conversation tool `mail`
 * posts when the chosen mailbox is Gmail.
 *
 * @example
 *   gmailDraftsWords(locale).failure.composeScopeMissing;
 */
export const gmailDraftsWords = dictionary({
	ja: {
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
