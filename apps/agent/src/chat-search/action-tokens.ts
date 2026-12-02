import type { SqlRun } from "../agents/thread-schema";

/**
 * The thread's memory of the Slack `action_token` each user's latest post mentioning the agent carried, over its
 * SQLite (`slack_action_tokens`, schema in src/agents/thread-schema.ts), so that `search_messages` also works
 * in replies in the thread that do not mention the agent. Tests build one over node:sqlite.
 */
export class SlackActionTokens {
	readonly #run: SqlRun;
	readonly #now: () => number;

	/**
	 * @param run Executes one statement; see {@link SqlRun}. The schema must already be migrated.
	 * @param now Unix epoch milliseconds; defaults to `Date.now`.
	 */
	constructor(run: SqlRun, now: () => number = Date.now) {
		this.#run = run;
		this.#now = now;
	}

	/**
	 * Returns the token to search with for a turn by `userId`: `received` (the turn's own) when there is one, which
	 * replaces the remembered one, otherwise the one remembered from the user's last mention in the thread.
	 *
	 * @returns `undefined` when the turn carried none and the user has not mentioned the agent in the thread.
	 */
	forTurn(userId: string, received: string | undefined): string | undefined {
		if (received !== undefined) {
			this.#run(
				`INSERT INTO slack_action_tokens (user_id, token, received_at) VALUES (?, ?, ?)
				ON CONFLICT (user_id) DO UPDATE SET token = excluded.token, received_at = excluded.received_at`,
				userId,
				received,
				this.#now(),
			);
			return received;
		}
		const [row] = this.#run(
			"SELECT token FROM slack_action_tokens WHERE user_id = ?",
			userId,
		);
		return typeof row?.token === "string" ? row.token : undefined;
	}
}
