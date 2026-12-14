import type { ChatChannel } from "../channels/resolver";
import { parsePlatform } from "../chat/platforms";
import { DEFAULT_LOCALE, type Locale, parseLocale } from "../i18n/locale";
import type { ChatUser, Env } from "../types";

/** One post `reminder`'s `send` delivered to another channel, and the thread it was asked from. */
export interface RelayRecord {
	id: number;
	/** The channel it was posted to, at the top level. */
	channel: ChatChannel;
	/** The Chat SDK thread ID of the replies to the delivered post. */
	threadId: string;
	/** The Chat SDK thread ID of the thread it was asked from, on the same platform. */
	sourceThreadId: string;
	/** Who asked for it, on the same platform. */
	requestedBy: ChatUser;
	/** The source thread's language, which the notice of the reply is written in. */
	locale: Locale;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** When its first reply was told back to the source thread, in Unix epoch milliseconds; `null` until then. */
	repliedAt: number | null;
	/** The platform's ID of that reply; `null` until then. */
	replyMessageId: string | null;
}

/** The posts `reminder`'s `send` delivered, kept in D1's `relays`. Get the Worker's with {@link relayStoreFor}. */
export interface RelayStore {
	/**
	 * Records a post just delivered to `channel`, whose replies are in `threadId`, as asked by `requestedBy` in
	 * `sourceThreadId`.
	 *
	 * @throws If `threadId` is already recorded.
	 */
	record(input: {
		channel: ChatChannel;
		threadId: string;
		sourceThreadId: string;
		requestedBy: ChatUser;
		locale: Locale;
	}): Promise<RelayRecord>;
	/** Returns the delivered post whose replies are in `threadId`, or `null` when the thread is none's. */
	findByThread(threadId: string): Promise<RelayRecord | null>;
	/**
	 * Marks the reply `messageId` as the first one of the delivered post whose replies are in `threadId`, so that it
	 * alone is told back to the source thread.
	 *
	 * @returns The delivered post as it now is, or `null` (nothing changed) when the thread is none's or a reply was
	 *   already marked, e.g. by another reply that came at the same time.
	 */
	claimReply(threadId: string, messageId: string): Promise<RelayRecord | null>;
	/**
	 * Takes back a {@link claimReply} of `messageId` whose notice could not be posted, so that a later reply, or
	 * the same one again, can be told.
	 */
	releaseReply(threadId: string, messageId: string): Promise<void>;
}

interface RelayRow {
	id: number;
	platform: string;
	channel_id: string;
	thread_id: string;
	source_thread_id: string;
	requested_by: string;
	locale: string;
	created_at: number;
	replied_at: number | null;
	reply_message_id: string | null;
}

const COLUMNS =
	"id, platform, channel_id, thread_id, source_thread_id, requested_by, locale, created_at, replied_at, reply_message_id";

/** {@link RelayStore} over D1's `relays` (migrations/0021_relays.sql). */
export class D1RelayStore implements RelayStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async record(input: {
		channel: ChatChannel;
		threadId: string;
		sourceThreadId: string;
		requestedBy: ChatUser;
		locale: Locale;
	}): Promise<RelayRecord> {
		if (input.requestedBy.platform !== input.channel.platform) {
			throw new Error(
				`a relay to ${input.channel.platform} cannot be asked for by a ${input.requestedBy.platform} user`,
			);
		}
		const row = await this.#db
			.prepare(
				`INSERT INTO relays (platform, channel_id, thread_id, source_thread_id, requested_by, locale, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.channel.platform,
				input.channel.channelId,
				input.threadId,
				input.sourceThreadId,
				input.requestedBy.userId,
				input.locale,
				this.#now(),
			)
			.first<RelayRow>();
		if (row === null) {
			throw new Error(
				`recording the relay to ${input.threadId} returned no row`,
			);
		}
		return recordOf(row);
	}

	async findByThread(threadId: string): Promise<RelayRecord | null> {
		const row = await this.#db
			.prepare(`SELECT ${COLUMNS} FROM relays WHERE thread_id = ?`)
			.bind(threadId)
			.first<RelayRow>();
		return row === null ? null : recordOf(row);
	}

	async claimReply(
		threadId: string,
		messageId: string,
	): Promise<RelayRecord | null> {
		// Checked in the same statement, so that two replies at once cannot both be told.
		const row = await this.#db
			.prepare(
				`UPDATE relays SET replied_at = ?, reply_message_id = ?
				WHERE thread_id = ? AND replied_at IS NULL
				RETURNING ${COLUMNS}`,
			)
			.bind(this.#now(), messageId, threadId)
			.first<RelayRow>();
		return row === null ? null : recordOf(row);
	}

	async releaseReply(threadId: string, messageId: string): Promise<void> {
		await this.#db
			.prepare(
				`UPDATE relays SET replied_at = NULL, reply_message_id = NULL
				WHERE thread_id = ? AND reply_message_id = ?`,
			)
			.bind(threadId, messageId)
			.run();
	}
}

/** Returns the {@link RelayStore} over the Worker's D1. */
export function relayStoreFor(env: Pick<Env, "DB">): RelayStore {
	return new D1RelayStore(env.DB);
}

function recordOf(row: RelayRow): RelayRecord {
	const platform = parsePlatform(row.platform);
	if (platform === null) {
		throw new Error(
			`relay ${row.id} is on ${JSON.stringify(row.platform)}, which the agent does not talk on`,
		);
	}
	return {
		id: row.id,
		channel: { platform, channelId: row.channel_id },
		threadId: row.thread_id,
		sourceThreadId: row.source_thread_id,
		requestedBy: { platform, userId: row.requested_by },
		// The column only takes the locales there are, so this fallback is for a locale removed later.
		locale: parseLocale(row.locale) ?? DEFAULT_LOCALE,
		createdAt: row.created_at,
		repliedAt: row.replied_at,
		replyMessageId: row.reply_message_id,
	};
}
