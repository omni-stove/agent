import type { ChatChannel } from "../channels/resolver";
import { parsePlatform } from "../chat/platforms";
import { type Locale, parseLocale } from "../i18n/locale";
import type { Env, RepoName } from "../types";

/**
 * Where a question stands (migrations/0026_investigations.sql): `dispatched` until investigator.yml's result comes,
 * then `answered` or `failed` as the run reported; `timed_out` when no result came in time. A result that comes after
 * the time-out still moves it to `answered` or `failed`.
 */
export type InvestigationStatus =
	| "dispatched"
	| "answered"
	| "failed"
	| "timed_out";

/** The statuses a result moves a question to. */
export type InvestigationOutcome = Extract<
	InvestigationStatus,
	"answered" | "failed"
>;

/** One question asked of a repo's code, and the thread its answer goes to. */
export interface InvestigationRecord {
	/** The id passed to investigator.yml as `investigation-id` (32 lowercase hex digits). */
	id: string;
	/** The repo whose investigator.yml was dispatched. */
	repo: RepoName;
	/** The channel the question was asked in. */
	channel: ChatChannel;
	/** The Chat SDK thread ID the answer is posted in. */
	threadId: string;
	/** The thread's language, which the answer is written in. */
	locale: Locale;
	/** The GitHub login of who asked. */
	requestedBy: string;
	/** The question as dispatched. */
	question: string;
	status: InvestigationStatus;
	/** The investigator.yml run whose result settled it; `null` until a result comes. */
	runUrl: string | null;
	/** Unix epoch milliseconds. */
	dispatchedAt: number;
	/** When it left `dispatched`, in Unix epoch milliseconds; `null` while dispatched. */
	settledAt: number | null;
}

/** What {@link InvestigationStore.record} takes: a question about to be dispatched. */
export type NewInvestigation = Pick<
	InvestigationRecord,
	"id" | "repo" | "channel" | "threadId" | "locale" | "requestedBy" | "question"
>;

/** The questions dispatched to investigator.yml, kept in D1's `investigations`. */
export interface InvestigationStore {
	/**
	 * Records a question as `dispatched` from now, before it is dispatched, so that a result that comes back at once
	 * finds it.
	 *
	 * @throws If `id` is already recorded.
	 */
	record(input: NewInvestigation): Promise<InvestigationRecord>;
	/** Returns the question `id`, or `null`. */
	find(id: string): Promise<InvestigationRecord | null>;
	/** Deletes a `dispatched` question whose dispatch did not go through, so that it is not timed out later. */
	forget(id: string): Promise<void>;
	/**
	 * Moves the question from `from` to `to` with the run that settled it. The status is checked in the same statement,
	 * so that a result sent twice, or a time-out at the same moment, does not settle it twice.
	 *
	 * @returns The question as it now is, or `null` (nothing changed) if it is not recorded or not at `from`.
	 */
	settle(input: {
		id: string;
		from: InvestigationStatus;
		to: InvestigationOutcome;
		runUrl: string;
	}): Promise<InvestigationRecord | null>;
	/**
	 * Puts a question that {@link settle} moved from `previous` to `from` back to `previous`, dropping the run, when its
	 * answer could not be posted and the result is to be sent again.
	 *
	 * @returns The question as it now is, or `null` if it was not at `from`.
	 */
	restore(input: {
		id: string;
		from: InvestigationOutcome;
		previous: Extract<InvestigationStatus, "dispatched" | "timed_out">;
	}): Promise<InvestigationRecord | null>;
	/**
	 * Moves every question still `dispatched` since `dispatchedBefore` (Unix epoch milliseconds, inclusive) to
	 * `timed_out` now.
	 *
	 * @returns The questions moved, oldest first.
	 */
	timeOut(dispatchedBefore: number): Promise<InvestigationRecord[]>;
}

interface InvestigationRow {
	id: string;
	repo: string;
	platform: string;
	channel_id: string;
	thread_id: string;
	locale: string;
	requested_by: string;
	question: string;
	status: InvestigationStatus;
	run_url: string | null;
	dispatched_at: number;
	settled_at: number | null;
}

const COLUMNS =
	"id, repo, platform, channel_id, thread_id, locale, requested_by, question, status, run_url, dispatched_at, settled_at";

/** {@link InvestigationStore} over D1's `investigations` (migrations/0026_investigations.sql). */
export class D1InvestigationStore implements InvestigationStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async record(input: NewInvestigation): Promise<InvestigationRecord> {
		const row = await this.#db
			.prepare(
				`INSERT INTO investigations (id, repo, platform, channel_id, thread_id, locale, requested_by, question,
					status, dispatched_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'dispatched', ?)
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.id,
				input.repo,
				input.channel.platform,
				input.channel.channelId,
				input.threadId,
				input.locale,
				input.requestedBy,
				input.question,
				this.#now(),
			)
			.first<InvestigationRow>();
		if (row === null) {
			throw new Error(
				`recording the investigation ${input.id} returned no row`,
			);
		}
		return recordOf(row);
	}

	async find(id: string): Promise<InvestigationRecord | null> {
		const row = await this.#db
			.prepare(`SELECT ${COLUMNS} FROM investigations WHERE id = ?`)
			.bind(id)
			.first<InvestigationRow>();
		return row === null ? null : recordOf(row);
	}

	async forget(id: string): Promise<void> {
		await this.#db
			.prepare(
				"DELETE FROM investigations WHERE id = ? AND status = 'dispatched'",
			)
			.bind(id)
			.run();
	}

	async settle(input: {
		id: string;
		from: InvestigationStatus;
		to: InvestigationOutcome;
		runUrl: string;
	}): Promise<InvestigationRecord | null> {
		const row = await this.#db
			.prepare(
				`UPDATE investigations SET status = ?, run_url = ?, settled_at = ?
				WHERE id = ? AND status = ?
				RETURNING ${COLUMNS}`,
			)
			.bind(input.to, input.runUrl, this.#now(), input.id, input.from)
			.first<InvestigationRow>();
		return row === null ? null : recordOf(row);
	}

	async restore(input: {
		id: string;
		from: InvestigationOutcome;
		previous: Extract<InvestigationStatus, "dispatched" | "timed_out">;
	}): Promise<InvestigationRecord | null> {
		const row = await this.#db
			.prepare(
				`UPDATE investigations SET status = ?1, run_url = NULL,
					settled_at = CASE WHEN ?1 = 'dispatched' THEN NULL ELSE settled_at END
				WHERE id = ?2 AND status = ?3
				RETURNING ${COLUMNS}`,
			)
			.bind(input.previous, input.id, input.from)
			.first<InvestigationRow>();
		return row === null ? null : recordOf(row);
	}

	async timeOut(dispatchedBefore: number): Promise<InvestigationRecord[]> {
		const { results } = await this.#db
			.prepare(
				`UPDATE investigations SET status = 'timed_out', settled_at = ?
				WHERE status = 'dispatched' AND dispatched_at <= ?
				RETURNING ${COLUMNS}`,
			)
			.bind(this.#now(), dispatchedBefore)
			.all<InvestigationRow>();
		// RETURNING gives the rows in no promised order.
		return results
			.map(recordOf)
			.sort((a, b) => a.dispatchedAt - b.dispatchedAt);
	}
}

function recordOf(row: InvestigationRow): InvestigationRecord {
	const platform = parsePlatform(row.platform);
	if (platform === null) {
		throw new Error(
			`the investigation ${row.id} names ${row.platform}, not a platform the agent talks on`,
		);
	}
	const locale = parseLocale(row.locale);
	if (locale === null) {
		throw new Error(
			`the investigation ${row.id} names ${row.locale}, not a language the agent writes in`,
		);
	}
	return {
		id: row.id,
		repo: row.repo as RepoName,
		channel: { platform, channelId: row.channel_id },
		threadId: row.thread_id,
		locale,
		requestedBy: row.requested_by,
		question: row.question,
		status: row.status,
		runUrl: row.run_url,
		dispatchedAt: row.dispatched_at,
		settledAt: row.settled_at,
	};
}

/** Returns the {@link InvestigationStore} over the Worker's D1 database (`DB`). */
export function investigationStoreFor(
	env: Pick<Env, "DB">,
): InvestigationStore {
	return new D1InvestigationStore(env.DB);
}
