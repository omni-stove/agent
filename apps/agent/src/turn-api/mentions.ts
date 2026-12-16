// Between the mark and the name, so that the text reads the same but no platform takes it for a mention.
const ZERO_WIDTH_SPACE = "​";

// Slack's `<@U…>`, `<!channel>`, `<!subteam^S…|@team>`, and Discord's `<@123>`, `<@!123>`, `<@&123>`.
const MARKUP_MENTION = /<([@!])(?:[!&])?([^<>|\s]*)(?:\|@?([^<>]*))?>/g;
// A bare `@name` not inside a word (so not an e-mail address), as Discord's `@everyone` and `@here` notify.
const BARE_MENTION = /(^|[^\p{L}\p{N}_.+-])@(?=[\p{L}\p{N}_])/gu;

/**
 * Rewrites every mention in `text` that a chat platform would notify someone of (Slack's and Discord's user, role,
 * group and channel-wide mentions, in markup or bare) as plain text that reads alike, e.g. `<@U1>` as `@​U1` and
 * `@everyone` as `@​everyone`, with a zero-width space after the `@`.
 *
 * Used on what an outside program sends through the API before it is posted in a channel, as no one in the channel
 * chose to be notified by it.
 */
export function defuseMentions(text: string): string {
	return text
		.replace(
			MARKUP_MENTION,
			(_, mark: string, id: string, label: string | undefined) => {
				const name =
					label?.trim() ||
					(mark === "!" ? id.replace(/^subteam\^/, "") : id) ||
					"mention";
				return `@${ZERO_WIDTH_SPACE}${name}`;
			},
		)
		.replace(BARE_MENTION, `$1@${ZERO_WIDTH_SPACE}`);
}
