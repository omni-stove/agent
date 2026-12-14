const BROADCAST = /<!(channel|here|everyone)(?:\|[^>]*)?>/g;
const SUBTEAM = /<!subteam\^[^|>]*(?:\|@?([^>]*))?>/g;

// Between `@` and the name, so that the text cannot become a mention again where Slack links bare names.
const ZERO_WIDTH_SPACE = "​";

/**
 * Rewrites the mentions of `text` that notify a whole channel or a user group (`<!channel>`, `<!here>`,
 * `<!everyone>`, `<!subteam^…>`) as plain text that reads the same (`@channel`, `@<handle>`) and notifies no one.
 * Mentions of single users (`<@U…>`) and other `<!…>` markup are kept.
 *
 * Used on the text of what the agent posts to Slack, which the model writes.
 */
export function silenceBroadcasts(text: string): string {
	return text
		.replace(BROADCAST, (_, name: string) => `@${ZERO_WIDTH_SPACE}${name}`)
		.replace(
			SUBTEAM,
			(_, handle: string | undefined) =>
				`@${ZERO_WIDTH_SPACE}${handle?.trim() || "subteam"}`,
		);
}
