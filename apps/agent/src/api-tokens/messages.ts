import { dictionary } from "../i18n/locale";

/** What one line of `api_token`'s `list` shows of a token; the channel and the issuer as the platform mentions them. */
export interface TokenLine {
	name: string;
	channel: string;
	issuer: string;
	/** `YYYY-MM-DD` in the reader's time zone. */
	created: string;
	/** `YYYY-MM-DD` in the reader's time zone; `null` when it has never been used. */
	lastUsed: string | null;
}

/**
 * The words of `api_token`: what it replies in the thread, what it shows the issuer alone, and why it refuses.
 *
 * @example
 *   apiTokenWords(locale).issued(name, channelMention(channel), mention(user));
 */
export const apiTokenWords = dictionary({
	ja: {
		issued: (name: string, channel: string, issuer: string) =>
			`API トークン「${name}」を発行しました。${channel} でだけ使え、頼まれたことは ${issuer} さんの名前で調べます。トークンは発行した人にだけ表示しました`,
		secret: (name: string, secret: string, endpoint: string) =>
			[
				`API トークン「${name}」です。表示はこの 1 度だけで、agent も覚えていません。なくしたら取り消して発行し直してください。`,
				"```",
				secret,
				"```",
				`\`POST ${endpoint}\` に \`Authorization: Bearer <トークン>\` と、依頼ごとに変える \`Idempotency-Key\` を付け、本文を \`{"prompt": "…"}\` にして送ります。`,
			].join("\n"),
		listed: (count: number) => `使える API トークンは ${count} 件です`,
		listLine: (line: TokenLine) =>
			`- **${line.name}**: ${line.channel}・発行 ${line.issuer}（${line.created}）・${line.lastUsed === null ? "まだ使われていません" : `最後に使われたのは ${line.lastUsed}`}`,
		none: "使える API トークンはありません",
		revoked: (name: string) =>
			`API トークン「${name}」を取り消しました。このトークンでの依頼はもう受け付けません`,
		adminOnly: "API トークンを扱えるのは agent の管理者だけです",
		notPublic:
			"API トークンは、ワークスペースの公開チャンネルでだけ発行できます。このチャンネルが公開か確かめられませんでした",
		unknownOperation: (given: string, operations: readonly string[]) =>
			`operation は ${operations.join("・")} のどれかで指定してください: ${given}`,
		nameMissing: "トークンの名前がありません",
		nameTooLong: (max: number) =>
			`トークンの名前は ${max} 文字以内にしてください`,
		exists: (name: string) =>
			`「${name}」という API トークンはもう使われています。別の名前にするか、先に取り消してください`,
		notFound: (name: string, names: readonly string[]) =>
			names.length === 0
				? `「${name}」という使える API トークンはありません。まだ 1 件もありません`
				: `「${name}」という使える API トークンはありません。あるのは ${names.map((each) => `「${each}」`).join("")} です`,
	},
	en: {
		issued: (name, channel, issuer) =>
			`Issued the API token "${name}". It works in ${channel} only, and what it asks is looked into as ${issuer}. The token was shown to its issuer alone`,
		secret: (name, secret, endpoint) =>
			[
				`This is the API token "${name}". It is shown this once and the agent does not keep it; if it is lost, revoke it and issue another.`,
				"```",
				secret,
				"```",
				`Send \`POST ${endpoint}\` with \`Authorization: Bearer <token>\`, an \`Idempotency-Key\` new to each request, and the body \`{"prompt": "…"}\`.`,
			].join("\n"),
		listed: (count) =>
			`There ${count === 1 ? "is" : "are"} ${count} API ${count === 1 ? "token" : "tokens"} in use`,
		listLine: (line) =>
			`- **${line.name}**: ${line.channel}, issued by ${line.issuer} (${line.created}), ${line.lastUsed === null ? "never used" : `last used ${line.lastUsed}`}`,
		none: "There are no API tokens in use",
		revoked: (name) =>
			`Revoked the API token "${name}". Requests with it are no longer taken`,
		adminOnly: "Only an admin of the agent can manage API tokens",
		notPublic:
			"API tokens can only be issued in a public channel of the workspace, and this channel could not be confirmed to be one",
		unknownOperation: (given, operations) =>
			`Give operation as one of ${operations.join(", ")}: ${given}`,
		nameMissing: "The token has no name",
		nameTooLong: (max) => `Keep the token's name within ${max} characters`,
		exists: (name) =>
			`An API token called "${name}" is already in use. Choose another name, or revoke that one first`,
		notFound: (name, names) =>
			names.length === 0
				? `There is no API token in use called "${name}". There are none yet`
				: `There is no API token in use called "${name}". There are ${names.map((each) => `"${each}"`).join(", ")}`,
	},
});
