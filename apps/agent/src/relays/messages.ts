import { dictionary } from "../i18n/locale";
import type { RelayRefusal } from "./channels";

/**
 * The words of `reminder`'s `send`: the post delivered to the other channel, the reply and refusals (`ToolError`)
 * in the source thread, and the notice of the first reply to the delivered post (`notifyRelayReply`). `to`,
 * `requester` and `channel` are passed as the platform's mentions, links as URLs.
 *
 * @example
 *   relayWords(locale).delivered("<#C1>", url);
 */
export const relayWords = dictionary({
	ja: {
		post: (
			to: string | null,
			text: string,
			requester: string,
			source: string | null,
		) =>
			[
				to === null ? text : `${to}\n${text}`,
				"",
				source === null
					? `（${requester} さんの依頼で agent が届けました）`
					: `（${requester} さんの依頼で agent が届けました: [元のスレッド](${source})）`,
			].join("\n"),
		delivered: (channel: string, url: string | null) =>
			url === null
				? `${channel} に届けました。返信が付いたらこのスレッドでお知らせします`
				: `${channel} に[届けました](${url})。返信が付いたらこのスレッドでお知らせします`,
		replied: (requester: string, channel: string, link: string) =>
			`${requester} ${channel} に届けた投稿に[返信](${link})が付きました`,
		emptyText: "届ける内容が空です",
		textTooLong: (max: number) =>
			`届ける内容が長すぎます。${max} 文字以内にまとめてください`,
		channelMissing:
			"届け先のチャンネルがありません。投稿にあるチャンネルのメンションから ID を渡してください",
		channelInvalid: (given: string) =>
			`${given} をチャンネルの ID として読めません。投稿にあるチャンネルのメンションから ID を渡してください`,
		recipientInvalid: (given: string) =>
			`${given} をメンションする相手のユーザー ID として読めません`,
		tooManyRecipients: (max: number) =>
			`メンションする相手が多すぎます。${max} 人以内にしてください`,
		refused: (channel: string, reason: RelayRefusal): string => {
			switch (reason) {
				case "private":
					return `${channel} は非公開のチャンネルなので届けません。届けられるのは公開チャンネルだけです`;
				case "direct":
					return `${channel} は DM なので届けません。届けられるのは公開チャンネルだけです`;
				case "outside":
					return `${channel} はこの workspace・サーバーの外の人も読めるチャンネルなので届けません`;
				case "archived":
					return `${channel} はアーカイブされているので届けられません`;
				case "unknown":
					return `${channel} が公開チャンネルかどうかを確かめられないので届けません。届けられるのは、この workspace・サーバーの公開チャンネルだけです`;
			}
		},
	},
	en: {
		post: (to, text, requester, source) =>
			[
				to === null ? text : `${to}\n${text}`,
				"",
				source === null
					? `(Delivered by the agent at ${requester}'s request)`
					: `(Delivered by the agent at ${requester}'s request: [original thread](${source}))`,
			].join("\n"),
		delivered: (channel, url) =>
			url === null
				? `Delivered to ${channel}. I'll tell this thread when someone replies there`
				: `[Delivered](${url}) to ${channel}. I'll tell this thread when someone replies there`,
		replied: (requester, channel, link) =>
			`${requester} Someone [replied](${link}) to the post delivered to ${channel}`,
		emptyText: "There is nothing to deliver",
		textTooLong: (max) =>
			`What to deliver is too long. Keep it within ${max} characters`,
		channelMissing:
			"No channel to deliver to. Give the ID from the channel's mention in the post",
		channelInvalid: (given) =>
			`${given} cannot be read as a channel ID. Give the ID from the channel's mention in the post`,
		recipientInvalid: (given) =>
			`${given} cannot be read as the user ID of someone to mention`,
		tooManyRecipients: (max) =>
			`Too many people to mention. Name at most ${max}`,
		refused: (channel, reason) => {
			switch (reason) {
				case "private":
					return `${channel} is a private channel, so nothing was delivered. Only public channels can be delivered to`;
				case "direct":
					return `${channel} is a DM, so nothing was delivered. Only public channels can be delivered to`;
				case "outside":
					return `${channel} can be read by people outside this workspace or server, so nothing was delivered`;
				case "archived":
					return `${channel} is archived, so nothing can be delivered to it`;
				case "unknown":
					return `Could not confirm that ${channel} is a public channel, so nothing was delivered. Only public channels of this workspace or server can be delivered to`;
			}
		},
	},
});
