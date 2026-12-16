import type {
	Env,
	LlmUsage,
	RequestEvent,
	RequestEventLog,
	UsageLedger,
} from "../types";

/** {@link UsageLedger} over D1's `llm_usage` (migrations/0007_metrics.sql). */
export class D1UsageLedger implements UsageLedger {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	/**
	 * Appends `usage` with the current time, unless a row of the same source, run and `runAttempt` is already
	 * there. Never rejects: token counts that are not non-negative integers, a negative cost, or a failing D1 write
	 * are logged with the usage and the usage is dropped.
	 */
	async record(usage: LlmUsage): Promise<void> {
		try {
			for (const [name, count] of Object.entries({
				inputTokens: usage.inputTokens,
				outputTokens: usage.outputTokens,
				cacheReadTokens: usage.cacheReadTokens,
				cacheWriteTokens: usage.cacheWriteTokens,
			})) {
				// SQLite would store 1.5 or NaN in an INTEGER column without complaint, which would skew every sum.
				if (!Number.isSafeInteger(count) || count < 0) {
					throw new Error(`${name} is not a token count: ${count}`);
				}
			}
			if (
				usage.costUsd !== null &&
				!(Number.isFinite(usage.costUsd) && usage.costUsd >= 0)
			) {
				throw new Error(`costUsd is not a cost: ${usage.costUsd}`);
			}
			await this.#db
				.prepare(
					`INSERT INTO llm_usage
					(source, thread_id, repo, issue_number, model, input_tokens, output_tokens, cache_read_tokens,
					cache_write_tokens, cost_usd, run_id, run_attempt, recorded_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					-- Only llm_usage_run_attempt can conflict; OR IGNORE would also drop rows breaking NOT NULL.
					ON CONFLICT DO NOTHING`,
				)
				.bind(
					usage.source,
					usage.threadId,
					usage.repo,
					usage.issueNumber,
					usage.model,
					usage.inputTokens,
					usage.outputTokens,
					usage.cacheReadTokens,
					usage.cacheWriteTokens,
					usage.costUsd,
					"runId" in usage ? usage.runId : null,
					"runId" in usage ? (usage.runAttempt ?? null) : null,
					this.#now(),
				)
				.run();
		} catch (error) {
			console.error(
				`failed to record LLM usage ${describeUsage(usage)}`,
				error,
			);
		}
	}
}

/** {@link RequestEventLog} over D1's `request_events` (migrations/0007_metrics.sql). */
export class D1RequestEventLog implements RequestEventLog {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	/**
	 * Appends `event` with the current time, its `detail` stored as a JSON object (`{}` when omitted). Never
	 * rejects: a `detail` that cannot be serialized or a failing D1 write is logged with the event and the event is
	 * dropped.
	 */
	async record(event: RequestEvent): Promise<void> {
		try {
			await this.#db
				.prepare(
					`INSERT INTO request_events (thread_id, repo, issue_number, kind, detail, recorded_at)
					VALUES (?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					event.threadId,
					event.repo,
					event.issueNumber,
					event.kind,
					JSON.stringify(event.detail ?? {}),
					this.#now(),
				)
				.run();
		} catch (error) {
			console.error(
				`failed to record request event ${event.kind} of ${event.threadId} (${event.repo}#${event.issueNumber ?? "-"})`,
				error,
			);
		}
	}
}

function describeUsage(usage: LlmUsage): string {
	const where =
		usage.source === "conversation"
			? usage.threadId
			: usage.source === "mail"
				? `${usage.repo} ${usage.threadId ?? "(not posted)"}`
				: usage.issueNumber === null
					? `${usage.repo} run ${usage.runId}`
					: `${usage.repo}#${usage.issueNumber} run ${usage.runId}`;
	return `${usage.source} ${where} ${usage.model} (in ${usage.inputTokens}, out ${usage.outputTokens}, cache read ${usage.cacheReadTokens}, cache write ${usage.cacheWriteTokens})`;
}

/** Returns the {@link UsageLedger} over the Worker's D1 database (`DB`). */
export function usageLedgerFor(env: Pick<Env, "DB">): UsageLedger {
	return new D1UsageLedger(env.DB);
}

/** Returns the {@link RequestEventLog} over the Worker's D1 database (`DB`). */
export function requestEventLogFor(env: Pick<Env, "DB">): RequestEventLog {
	return new D1RequestEventLog(env.DB);
}
