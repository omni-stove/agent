import type { ChatUser, Env } from "../types";

/** What {@link ResearchRunLedger.reserve} records. */
export interface ResearchReservation {
	user: ChatUser;
	/** The Chat SDK thread ID. */
	threadId: string;
	/** The request's ID in the thread's `research_requests`. */
	requestId: number;
	/** Unix epoch milliseconds. */
	at: number;
	/** How many research requests `user` may have made within `windowMs` before `at`, this one included. */
	limit: number;
	windowMs: number;
}

/** The background research each person asked for, across threads. Get the Worker's with {@link researchRunsFor}. */
export interface ResearchRunLedger {
	/**
	 * Records the request of `reservation`, unless its user already made `limit` within the window.
	 *
	 * @returns `false`, with nothing recorded, when the user is at the limit.
	 */
	reserve(reservation: ResearchReservation): Promise<boolean>;
	/** Removes the record of a request that did not start after all, so that it does not count. */
	release(threadId: string, requestId: number): Promise<void>;
}

/** {@link ResearchRunLedger} over D1's `research_runs` (migrations/0030_research_runs.sql). */
export class D1ResearchRunLedger implements ResearchRunLedger {
	readonly #db: D1Database;

	constructor(db: D1Database) {
		this.#db = db;
	}

	async reserve(reservation: ResearchReservation): Promise<boolean> {
		const { user, threadId, requestId, at, limit, windowMs } = reservation;
		// One statement, so that two requests made at once by the same person cannot both pass the limit.
		const { results } = await this.#db
			.prepare(
				`INSERT INTO research_runs (platform, user_id, thread_id, request_id, created_at)
				SELECT ?, ?, ?, ?, ?
				WHERE (SELECT COUNT(*) FROM research_runs WHERE platform = ? AND user_id = ? AND created_at > ?) < ?
				RETURNING id`,
			)
			.bind(
				user.platform,
				user.userId,
				threadId,
				requestId,
				at,
				user.platform,
				user.userId,
				at - windowMs,
				limit,
			)
			.all<{ id: number }>();
		return results.length > 0;
	}

	async release(threadId: string, requestId: number): Promise<void> {
		await this.#db
			.prepare(
				"DELETE FROM research_runs WHERE thread_id = ? AND request_id = ?",
			)
			.bind(threadId, requestId)
			.run();
	}
}

/** Returns the {@link ResearchRunLedger} over the Worker's D1. */
export function researchRunsFor(env: Pick<Env, "DB">): ResearchRunLedger {
	return new D1ResearchRunLedger(env.DB);
}
