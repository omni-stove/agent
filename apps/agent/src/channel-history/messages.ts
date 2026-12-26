import { dictionary } from "../i18n/locale";

/**
 * The reasons a read of channels is refused (`ChannelHistoryError`) or a channel is not read
 * (`UnreadableChannel.reason`), which `channel_history` relays to the thread.
 *
 * @example
 *   channelHistoryWords(locale).privateChannel;
 */
export const channelHistoryWords = dictionary({
	ja: {
		noChannels: "読むチャンネルを 1 つ以上指定してください",
		tooManyChannels: (max: number) =>
			`一度に読めるチャンネルは ${max} つまでです。分けて頼んでください`,
		tooLong: (days: number) =>
			`一度に読める期間は ${days} 日までです。期間を分けて頼んでください`,
		backwards: "期間の終わりが始まりより前です",
		notFound:
			"この名前の公開チャンネルが見つかりません。チャンネル名を確かめてください",
		privateChannel:
			"非公開チャンネルは読みません。公開チャンネルだけを読めます",
		directMessage: "DM やグループ DM は読みません。公開チャンネルだけを読めます",
		externalChannel:
			"社外と共有しているチャンネルは読みません。社内だけの公開チャンネルを読めます",
		notChannel: "公開チャンネルではないため読みません",
		guestNotMember:
			"ゲストとして参加していないチャンネルは読めません。参加しているチャンネルを指定してください",
		notMember:
			"Slack App がこのチャンネルに参加していないため読めません。チャンネルで「/invite」と入力し、この agent の Slack App を招待してから、もう一度頼んでください",
		rateLimited:
			"Slack の API の呼び出し回数の上限に達したため読めませんでした。しばらくしてからやり直してください",
		missingScope:
			"Slack App にチャンネルを読む権限がありません。管理者に Bot のスコープ（channels:read、channels:history、users:read）を確かめてもらってください",
		unreachable:
			"Slack に接続できませんでした。しばらくしてからやり直してください",
		failed: (error: string) =>
			`Slack からチャンネルを読めませんでした（${error}）`,
	},
	en: {
		noChannels: "Name at least one channel to read",
		tooManyChannels: (max: number) =>
			`Up to ${max} channels can be read at once. Ask for them separately`,
		tooLong: (days: number) =>
			`Up to ${days} days can be read at once. Split the period`,
		backwards: "The period ends before it starts",
		notFound:
			"No public channel goes by this name. Check the channel's name",
		privateChannel:
			"Private channels aren't read. Only public channels can be",
		directMessage:
			"Direct and group messages aren't read. Only public channels can be",
		externalChannel:
			"Channels shared with other organizations aren't read. Only the company's own public channels can be",
		notChannel: "It isn't a public channel, so it isn't read",
		guestNotMember:
			"As a guest, you can only have the channels you're in read. Name one you're a member of",
		notMember:
			"The Slack app isn't in this channel, so it can't read it. Type /invite in the channel to add this agent's Slack app, then ask again",
		rateLimited:
			"The Slack API's rate limit was reached, so it couldn't be read. Try again in a while",
		missingScope:
			"The Slack app has no permission to read channels. Ask an administrator to check the bot's scopes (channels:read, channels:history, users:read)",
		unreachable: "Couldn't connect to Slack. Try again in a while",
		failed: (error: string) =>
			`Couldn't read the channel from Slack (${error})`,
	},
});
