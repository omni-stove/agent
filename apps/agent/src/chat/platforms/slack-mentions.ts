const BROADCAST = /<!(channel|here|everyone)(?:\|[^>]*)?>/g;
const SUBTEAM = /<!subteam\^[^|>]*(?:\|@?([^>]*))?>/g;
const GROUP_MENTION = /<!subteam\^(S[A-Z0-9]+)(?:\|@?([^>]*))?>/g;

// Between `@` and the name, so that the text cannot become a mention again where Slack links bare names.
const ZERO_WIDTH_SPACE = "​";

/**
 * Puts back the user group mentions of a Slack post into its text as the Chat SDK gives it, so that the conversation
 * can tell which group was meant by its ID (`survey` looks a group up by it).
 *
 * The SDK writes a post's `<!subteam^S0123|@design>` its own way, or drops it; the mention as Slack sent it is read
 * from the post's own event (`raw.text`). Each group mention not already in `text` replaces the first `@design` written there on its
 * own (not `@design-team` or `a@design.example`), or is added at the end when `text` has none.
 *
 * @param raw The post's Slack event, as the SDK keeps it; anything without a string `text` leaves `text` as it is.
 * @example
 *   withSlackGroupMentions("@design に聞いて", { text: "<!subteam^S0123|@design> に聞いて" });
 *   // "<!subteam^S0123|@design> に聞いて"
 */
export function withSlackGroupMentions(text: string, raw: unknown): string {
	const source = (raw as { text?: unknown } | null | undefined)?.text;
	if (typeof source !== "string") {
		return text;
	}
	let restored = text;
	const added: string[] = [];
	for (const [mention, groupId, handle] of source.matchAll(GROUP_MENTION)) {
		if (restored.includes(`subteam^${groupId}`)) {
			continue;
		}
		const name = handle?.trim() ?? "";
		const written = name === "" ? -1 : plainAt(restored, `@${name}`);
		if (written === -1) {
			added.push(mention);
			continue;
		}
		restored = `${restored.slice(0, written)}${mention}${restored.slice(written + name.length + 1)}`;
	}
	return added.length === 0 ? restored : `${restored} ${added.join(" ")}`;
}

const HANDLE_CHAR = /^[A-Za-z0-9._-]$/;

/**
 * Where `handle` is written in `text` on its own, or -1: not inside a mention put back already, nor as the start of a
 * longer handle (`@design-team`) or inside an address (`a@design.example`). A `.` right after it that nothing of a
 * handle follows ends a sentence, so `@design.` and `@design...` are one.
 */
function plainAt(text: string, handle: string): number {
	for (
		let at = text.indexOf(handle);
		at !== -1;
		at = text.indexOf(handle, at + 1)
	) {
		const before = text[at - 1] ?? "";
		const end = at + handle.length;
		const after = text[end] ?? "";
		const continues =
			HANDLE_CHAR.test(after) &&
			(after !== "." || /^[A-Za-z0-9_-]$/.test(text[end + 1] ?? ""));
		if (before !== "|" && !HANDLE_CHAR.test(before) && !continues) {
			return at;
		}
	}
	return -1;
}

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
