import { dictionary } from "../i18n/locale";

/**
 * The reasons a thread's posts cannot be read (`ChatHistoryError`'s message), which `chat_thread`'s `read_this`
 * relays to the thread.
 *
 * @example
 *   chatHistoryWords(locale).slack.unreachable;
 */
export const chatHistoryWords = dictionary({
	ja: {
		notThread: "このスレッドの投稿はプラットフォームから読めません",
		slack: {
			reasons: {
				missing_scope:
					"Slack App にスレッドを読む権限がありません。管理者に Bot のスコープ（channels:history、groups:history）を確かめてもらってください",
				not_in_channel:
					"Slack App がこのチャンネルに参加していないため、スレッドを読めません",
				channel_not_found: "このスレッドのチャンネルが Slack で見つかりません",
				thread_not_found: "このスレッドが Slack で見つかりません",
			},
			unreachable:
				"Slack に接続できませんでした。しばらくしてからやり直してください",
			rateLimited:
				"Slack の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
			noAnswer: (status: number) =>
				`Slack が応答しませんでした（${status}）。しばらくしてからやり直してください`,
			failed: (error: string) =>
				`Slack からスレッドを読めませんでした（${error}）`,
		},
		discord: {
			unreachable:
				"Discord に接続できませんでした。しばらくしてからやり直してください",
			rateLimited:
				"Discord の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
			forbidden:
				"bot にこのスレッドを読む権限がありません。管理者に bot の View Channel と Read Message History の権限を確かめてもらってください",
			notFound: "このスレッドが Discord で見つかりません",
			failed: (status: number) =>
				`Discord からスレッドを読めませんでした（${status}）。しばらくしてからやり直してください`,
		},
	},
	en: {
		notThread: "This thread's posts can't be read from the platform",
		slack: {
			reasons: {
				missing_scope:
					"The Slack app has no permission to read threads. Ask an administrator to check the bot's scopes (channels:history, groups:history)",
				not_in_channel:
					"The Slack app isn't in this channel, so it can't read the thread",
				channel_not_found: "Slack can't find this thread's channel",
				thread_not_found: "Slack can't find this thread",
			},
			unreachable: "Couldn't connect to Slack. Try again in a while",
			rateLimited:
				"The Slack API's rate limit was reached. Try again in a while",
			noAnswer: (status: number) =>
				`Slack didn't respond (${status}). Try again in a while`,
			failed: (error: string) =>
				`Couldn't read the thread from Slack (${error})`,
		},
		discord: {
			unreachable: "Couldn't connect to Discord. Try again in a while",
			rateLimited:
				"The Discord API's rate limit was reached. Try again in a while",
			forbidden:
				"The bot has no permission to read this thread. Ask an administrator to check the bot's View Channel and Read Message History permissions",
			notFound: "Discord can't find this thread",
			failed: (status: number) =>
				`Couldn't read the thread from Discord (${status}). Try again in a while`,
		},
	},
});
