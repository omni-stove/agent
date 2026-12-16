import type { Env } from "../types";

/**
 * Where a turn asked through the API is: `accepted` while it is being posted, `running` once posted in its thread,
 * then `answered` or `failed`.
 */
export type ApiTurnStatus = "accepted" | "running" | "answered" | "failed";

/** A turn accepted through the API, as D1's `api_turns` keeps it. Its prompt is not kept. */
export interface ApiTurnRecord {
	id: number;
	tokenId: number;
	idempotencyKey: string;
	/** The lowercase hex SHA-256 of the prompt, which tells a retry from another request under the same key. */
	bodySha256: string;
	status: ApiTurnStatus;
	/** The Chat SDK thread ID of the post it runs under; `null` while `accepted`. */
	threadId: string | null;
	/** The link to that post; `null` while `accepted`, or when none could be made. */
	postUrl: string | null;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** Unix epoch milliseconds. */
	updatedAt: number;
}

/**
 * What {@link ApiTurnStore.claim} found: the turn it recorded, the turn already recorded under the key, or that the
 * token asked too often, with the seconds until it may ask again.
 */
export type ApiTurnClaim =
	| { kind: "claimed"; turn: ApiTurnRecord }
	| { kind: "existing"; turn: ApiTurnRecord }
	| { kind: "rate_limited"; retryAfterSeconds: number };

/** The turns accepted through the API. Get the Worker's with {@link apiTurnsFor}. */
export interface ApiTurnStore {
	/**
	 * Records a turn of token `tokenId` under `idempotencyKey` as `accepted`, unless the key is already recorded or
	 * the token has `limit` turns recorded within the last `windowMs`; both are decided in one statement, so that two
	 * requests at once cannot both pass. A turn left `accepted` for longer than {@link STALE_ACCEPTED_MS} (the Worker
	 * stopped before posting it) is dropped and the key taken again.
	 */
	claim(input: {
		tokenId: number;
		idempotencyKey: string;
		bodySha256: string;
		limit: number;
		windowMs: number;
	}): Promise<ApiTurnClaim>;
	/** Moves `accepted` turn `id` to `running` in the thread of its post. */
	start(
		id: number,
		post: { threadId: string; url: string | null },
	): Promise<void>;
	/** Drops `accepted` turn `id`, whose post failed, so that a retry under the same key posts it again. */
	release(id: number): Promise<void>;
	/**
	 * Ends turn `id` that ran in `threadId`. A turn still `accepted` because `start` failed after the post is ended
	 * too, taking the thread, so that its key is not mistaken for a stalled post and posted again.
	 */
	settle(
		id: number,
		status: "answered" | "failed",
		threadId: string,
	): Promise<void>;
}

/** How long a turn may stay `accepted` before {@link ApiTurnStore.claim} takes its key again. */
export const STALE_ACCEPTED_MS = 2 * 60 * 1000;

interface TurnRow {
	id: number;
	token_id: number;
	idempotency_key: string;
	body_sha256: string;
	status: ApiTurnStatus;
	thread_id: string | null;
	post_url: string | null;
	created_at: number;
	updated_at: number;
}

const COLUMNS =
	"id, token_id, idempotency_key, body_sha256, status, thread_id, post_url, created_at, updated_at";

/**
 * {@link ApiTurnStore} over D1's `api_turns` (migrations/0031_api_tokens.sql). Get the Worker's with
 * {@link apiTurnsFor}; construct one directly only in tests.
 */
export class D1ApiTurnStore implements ApiTurnStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param options `now` (Unix epoch milliseconds) defaults to `Date.now`. */
	constructor(options: { db: D1Database; now?: () => number }) {
		this.#db = options.db;
		this.#now = options.now ?? Date.now;
	}

	async claim(input: {
		tokenId: number;
		idempotencyKey: string;
		bodySha256: string;
		limit: number;
		windowMs: number;
	}): Promise<ApiTurnClaim> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const now = this.#now();
			// SQLite needs the WHERE of an INSERT … SELECT to tell its upsert clause apart, which the limit gives it.
			const claimed = await this.#db
				.prepare(
					`INSERT INTO api_turns (token_id, idempotency_key, body_sha256, status, created_at, updated_at)
					SELECT ?1, ?2, ?3, 'accepted', ?4, ?4
					WHERE (SELECT COUNT(*) FROM api_turns WHERE token_id = ?1 AND created_at > ?5) < ?6
					ON CONFLICT (token_id, idempotency_key) DO NOTHING
					RETURNING ${COLUMNS}`,
				)
				.bind(
					input.tokenId,
					input.idempotencyKey,
					input.bodySha256,
					now,
					now - input.windowMs,
					input.limit,
				)
				.first<TurnRow>();
			if (claimed !== null) {
				return { kind: "claimed", turn: toTurn(claimed) };
			}
			const existing = await this.#db
				.prepare(
					`SELECT ${COLUMNS} FROM api_turns WHERE token_id = ? AND idempotency_key = ?`,
				)
				.bind(input.tokenId, input.idempotencyKey)
				.first<TurnRow>();
			if (existing === null) {
				const oldest = await this.#db
					.prepare(
						"SELECT MIN(created_at) AS oldest FROM api_turns WHERE token_id = ? AND created_at > ?",
					)
					.bind(input.tokenId, now - input.windowMs)
					.first<number | null>("oldest");
				const freeAt = (oldest ?? now) + input.windowMs;
				return {
					kind: "rate_limited",
					retryAfterSeconds: Math.max(1, Math.ceil((freeAt - now) / 1000)),
				};
			}
			if (
				attempt === 0 &&
				existing.status === "accepted" &&
				existing.updated_at < now - STALE_ACCEPTED_MS
			) {
				await this.#db
					.prepare(
						"DELETE FROM api_turns WHERE id = ? AND status = 'accepted' AND updated_at = ?",
					)
					.bind(existing.id, existing.updated_at)
					.run();
				continue;
			}
			return { kind: "existing", turn: toTurn(existing) };
		}
		throw new Error(
			`the API turn of token ${input.tokenId} could not be claimed after dropping a stale one`,
		);
	}

	async start(
		id: number,
		post: { threadId: string; url: string | null },
	): Promise<void> {
		await this.#db
			.prepare(
				"UPDATE api_turns SET status = 'running', thread_id = ?, post_url = ?, updated_at = ? WHERE id = ? AND status = 'accepted'",
			)
			.bind(post.threadId, post.url, this.#now(), id)
			.run();
	}

	async release(id: number): Promise<void> {
		await this.#db
			.prepare("DELETE FROM api_turns WHERE id = ? AND status = 'accepted'")
			.bind(id)
			.run();
	}

	async settle(
		id: number,
		status: "answered" | "failed",
		threadId: string,
	): Promise<void> {
		await this.#db
			.prepare(
				"UPDATE api_turns SET status = ?, thread_id = COALESCE(thread_id, ?), updated_at = ? WHERE id = ? AND status IN ('accepted', 'running')",
			)
			.bind(status, threadId, this.#now(), id)
			.run();
	}
}

/** Returns the {@link ApiTurnStore} over the Worker's D1. */
export function apiTurnsFor(env: Pick<Env, "DB">): ApiTurnStore {
	return new D1ApiTurnStore({ db: env.DB });
}

function toTurn(row: TurnRow): ApiTurnRecord {
	return {
		id: row.id,
		tokenId: row.token_id,
		idempotencyKey: row.idempotency_key,
		bodySha256: row.body_sha256,
		status: row.status,
		threadId: row.thread_id,
		postUrl: row.post_url,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}
