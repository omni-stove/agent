import { dictionary } from "../i18n/locale";

/**
 * The reasons a search of the chat's posts cannot be done (`ChatSearchError`'s message), which `search_messages`
 * relays to the thread.
 *
 * @example
 *   chatSearchWords(locale).slack.unreachable;
 */
export const chatSearchWords = dictionary({
	ja: {
		slack: {
			reasons: {
				invalid_action_token:
					"Slack の検索の期限が切れました。@agent をつけてもう一度頼んでください",
				missing_scope:
					"Slack App に検索の権限がありません。管理者に Bot のスコープ search:read.public を足してもらってください",
				feature_not_enabled:
					"この Slack ワークスペースでは、アプリからの検索（Real-time Search API）が使えません",
				assistant_search_context_disabled:
					"この Slack ワークスペースでは、アプリからの検索が管理者によって止められています",
				ratelimited:
					"Slack の検索の回数の上限に達しました。1分ほど待ってからやり直してください",
				not_allowed_token_type:
					"Slack App の設定のため検索できません。管理者に Bot のスコープ search:read.public を確かめてもらってください",
			},
			slackUsersOnly: "Slack の検索は Slack のユーザーの依頼でだけできます",
			noActionToken:
				"Slack の検索は、このスレッドで一度 @agent をつけて投稿した人だけが頼めます。@agent をつけてもう一度頼んでください",
			unreachable:
				"Slack に接続できませんでした。しばらくしてからやり直してください",
			noAnswer: (status: number) =>
				`Slack の検索が応答しませんでした（${status}）。しばらくしてからやり直してください`,
			failed: (error: string) => `Slack で検索できませんでした（${error}）`,
		},
		discord: {
			discordUsersOnly:
				"Discord の検索は Discord のユーザーの依頼でだけできます",
			unreachable:
				"Discord に接続できませんでした。しばらくしてからやり直してください",
			indexing:
				"Discord がこのサーバーの投稿の索引をまだ作っています。少し待ってからやり直してください",
			rateLimited:
				"Discord の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
			forbidden:
				"bot にサーバーの投稿を検索する権限がありません。管理者に bot の Read Message History の権限を確かめてもらってください",
			failed: (status: number) =>
				`Discord で検索できませんでした（${status}）。しばらくしてからやり直してください`,
		},
	},
	en: {
		slack: {
			reasons: {
				invalid_action_token:
					"The Slack search has expired. Mention @agent and ask again",
				missing_scope:
					"The Slack app has no permission to search. Ask an administrator to add the bot scope search:read.public",
				feature_not_enabled:
					"This Slack workspace doesn't allow searching from apps (the Real-time Search API)",
				assistant_search_context_disabled:
					"An administrator has turned off searching from apps in this Slack workspace",
				ratelimited:
					"The Slack search limit was reached. Wait about a minute and try again",
				not_allowed_token_type:
					"The Slack app's settings don't allow searching. Ask an administrator to check the bot scope search:read.public",
			},
			slackUsersOnly: "Slack can only be searched when a Slack user asks",
			noActionToken:
				"Slack can only be searched for someone who has posted in this thread with @agent. Mention @agent and ask again",
			unreachable: "Couldn't connect to Slack. Try again in a while",
			noAnswer: (status: number) =>
				`The Slack search didn't respond (${status}). Try again in a while`,
			failed: (error: string) => `Couldn't search Slack (${error})`,
		},
		discord: {
			discordUsersOnly: "Discord can only be searched when a Discord user asks",
			unreachable: "Couldn't connect to Discord. Try again in a while",
			indexing:
				"Discord is still indexing this server's posts. Wait a little and try again",
			rateLimited:
				"The Discord API's rate limit was reached. Try again in a while",
			forbidden:
				"The bot has no permission to search the server's posts. Ask an administrator to check the bot's Read Message History permission",
			failed: (status: number) =>
				`Couldn't search Discord (${status}). Try again in a while`,
		},
	},
});
