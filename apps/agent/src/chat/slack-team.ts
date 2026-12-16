/** What {@link slackRequestTeam} reads from a Slack request's body. */
export type SlackRequestTeam =
	| { kind: "verification" }
	| { kind: "team"; teamId: string }
	| { kind: "unknown" };

/**
 * Reads which workspace a Slack request comes from, out of its raw body: `team_id` of an Events API callback
 * (JSON), `team.id` of an Interactivity `payload` or `team_id` of a slash command (form-encoded).
 *
 * @param body The raw bytes as sent, already signature-checked.
 * @param contentType The request's `Content-Type`; `undefined` if absent.
 * @returns `verification` for a `url_verification` handshake, which names no workspace; `unknown` when the body
 *   cannot be parsed or names none.
 */
export function slackRequestTeam(
	body: Uint8Array,
	contentType: string | undefined,
): SlackRequestTeam {
	const text = new TextDecoder().decode(body);
	const type = (contentType ?? "").split(";")[0].trim().toLowerCase();
	if (type === "application/x-www-form-urlencoded") {
		const form = new URLSearchParams(text);
		const payload = form.get("payload");
		if (payload !== null) {
			const parsed = parseObject(payload);
			const team = parsed?.team;
			return teamOf(
				typeof team === "object" && team !== null
					? (team as Record<string, unknown>).id
					: undefined,
			);
		}
		return teamOf(form.get("team_id"));
	}
	const parsed = parseObject(text);
	if (parsed?.type === "url_verification") {
		return { kind: "verification" };
	}
	return teamOf(parsed?.team_id);
}

function parseObject(text: string): Record<string, unknown> | null {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function teamOf(value: unknown): SlackRequestTeam {
	return typeof value === "string" && value !== ""
		? { kind: "team", teamId: value }
		: { kind: "unknown" };
}

/** Who a bot token is, as Slack's `auth.test` tells it. */
export interface SlackBotIdentity {
	/** The workspace the token is installed in. */
	teamId: string;
	/** The bot's user ID, which its posts and reactions carry; `null` when Slack did not give it. */
	userId: string | null;
	/** The bot's bot ID, which its posts carry as `bot_id`; `null` when Slack did not give it. */
	botId: string | null;
}

// One lookup per isolate and token: who a bot token belongs to never changes.
const botIdentities = new Map<string, Promise<SlackBotIdentity>>();

/**
 * Returns who the bot token `token` is, from Slack's `auth.test`, cached for the isolate's lifetime.
 *
 * @param fetcher Defaults to the global `fetch`.
 * @throws When Slack does not answer or refuses the token; the failure is not cached.
 */
export function botIdentity(
	token: string,
	fetcher: typeof fetch = fetch,
): Promise<SlackBotIdentity> {
	const cached = botIdentities.get(token);
	if (cached !== undefined) {
		return cached;
	}
	const lookup = (async () => {
		const response = await fetcher("https://slack.com/api/auth.test", {
			method: "POST",
			headers: { Authorization: `Bearer ${token}` },
		});
		const body = (await response.json()) as {
			ok?: boolean;
			team_id?: unknown;
			user_id?: unknown;
			bot_id?: unknown;
			error?: unknown;
		};
		if (body.ok !== true || typeof body.team_id !== "string") {
			throw new Error(
				`Slack auth.test refused the bot token: ${String(body.error ?? response.status)}`,
			);
		}
		return {
			teamId: body.team_id,
			userId: nonEmpty(body.user_id),
			botId: nonEmpty(body.bot_id),
		};
	})();
	botIdentities.set(token, lookup);
	lookup.catch(() => botIdentities.delete(token));
	return lookup;
}

/**
 * Returns the ID of the workspace the bot token `token` is installed in ({@link botIdentity}). Compare a request's
 * {@link slackRequestTeam} with it to refuse other workspaces.
 *
 * @param fetcher Defaults to the global `fetch`.
 * @throws When Slack does not answer or refuses the token; the failure is not cached.
 */
export async function botTeamId(
	token: string,
	fetcher: typeof fetch = fetch,
): Promise<string> {
	return (await botIdentity(token, fetcher)).teamId;
}

function nonEmpty(value: unknown): string | null {
	return typeof value === "string" && value !== "" ? value : null;
}
