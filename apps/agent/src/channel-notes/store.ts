import type { ChatChannel } from "../channels/resolver";
import type { ChatUser, Env } from "../types";

/** One thing a channel asked the agent to keep in mind, such as where its minutes go. */
export interface ChannelNote {
	/** Unique in the channel and never given again, even after the note is deleted. */
	number: number;
	/** In the language it was written in. */
	body: string;
	/** The platform's user ID of who wrote it. */
	createdBy: string;
	/** The platform's user ID of who wrote it or last changed it. */
	updatedBy: string;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** Unix epoch milliseconds. */
	updatedAt: number;
}

/** The notes of one channel. Get the Worker's with {@link channelNotesFor}. */
export interface ChannelNoteStore {
	/** Returns every note of the channel, oldest number first. */
	list(): Promise<ChannelNote[]>;
	/**
	 * Adds a note under the channel's next number.
	 *
	 * @param max How many notes the channel may have, this one included.
	 * @returns The note, or `null`, with nothing changed, when the channel already has `max`.
	 */
	create(
		body: string,
		user: ChatUser,
		max: number,
	): Promise<ChannelNote | null>;
	/** Replaces the body of note `number`. @returns The note as changed, or `null` when the channel has none of it. */
	update(
		number: number,
		body: string,
		user: ChatUser,
	): Promise<ChannelNote | null>;
	/** Deletes note `number`. @returns What it was, or `null` when the channel has none of it. */
	delete(number: number): Promise<ChannelNote | null>;
}

interface NoteRow {
	number: number;
	body: string;
	created_by: string;
	updated_by: string;
	created_at: number;
	updated_at: number;
}

const COLUMNS = "number, body, created_by, updated_by, created_at, updated_at";

/** {@link ChannelNoteStore} over D1's `channel_notes` and `channel_note_counters` (migrations/0028_channel_notes.sql). */
export class D1ChannelNoteStore implements ChannelNoteStore {
	readonly #db: D1Database;
	readonly #channel: ChatChannel;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(
		db: D1Database,
		channel: ChatChannel,
		now: () => number = Date.now,
	) {
		this.#db = db;
		this.#channel = channel;
		this.#now = now;
	}

	async list(): Promise<ChannelNote[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM channel_notes WHERE platform = ? AND channel_id = ? ORDER BY number`,
			)
			.bind(this.#channel.platform, this.#channel.channelId)
			.all<NoteRow>();
		return results.map(toNote);
	}

	async create(
		body: string,
		user: ChatUser,
		max: number,
	): Promise<ChannelNote | null> {
		const { platform, channelId } = this.#channel;
		const now = this.#now();
		const room =
			"(SELECT COUNT(*) FROM channel_notes WHERE platform = ? AND channel_id = ?) < ?";
		// One batch is one transaction, so that two notes saved at once neither share a number nor pass the limit.
		const [, inserted] = await this.#db.batch<NoteRow>([
			this.#db
				.prepare(
					`INSERT INTO channel_note_counters (platform, channel_id, last_number)
					SELECT ?, ?, 1 WHERE ${room}
					ON CONFLICT (platform, channel_id) DO UPDATE SET last_number = last_number + 1`,
				)
				.bind(platform, channelId, platform, channelId, max),
			this.#db
				.prepare(
					`INSERT INTO channel_notes (platform, channel_id, number, body, created_by, updated_by, created_at, updated_at)
					SELECT platform, channel_id, last_number, ?, ?, ?, ?, ?
					FROM channel_note_counters WHERE platform = ? AND channel_id = ? AND ${room}
					RETURNING ${COLUMNS}`,
				)
				.bind(
					body,
					user.userId,
					user.userId,
					now,
					now,
					platform,
					channelId,
					platform,
					channelId,
					max,
				),
		]);
		const row = inserted?.results[0];
		return row === undefined ? null : toNote(row);
	}

	async update(
		number: number,
		body: string,
		user: ChatUser,
	): Promise<ChannelNote | null> {
		const { results } = await this.#db
			.prepare(
				`UPDATE channel_notes SET body = ?, updated_by = ?, updated_at = ?
				WHERE platform = ? AND channel_id = ? AND number = ?
				RETURNING ${COLUMNS}`,
			)
			.bind(
				body,
				user.userId,
				this.#now(),
				this.#channel.platform,
				this.#channel.channelId,
				number,
			)
			.all<NoteRow>();
		const row = results[0];
		return row === undefined ? null : toNote(row);
	}

	async delete(number: number): Promise<ChannelNote | null> {
		const { results } = await this.#db
			.prepare(
				`DELETE FROM channel_notes WHERE platform = ? AND channel_id = ? AND number = ? RETURNING ${COLUMNS}`,
			)
			.bind(this.#channel.platform, this.#channel.channelId, number)
			.all<NoteRow>();
		const row = results[0];
		return row === undefined ? null : toNote(row);
	}
}

/** Returns the {@link ChannelNoteStore} of `channel` over the Worker's D1. */
export function channelNotesFor(
	env: Pick<Env, "DB">,
	channel: ChatChannel,
	now?: () => number,
): ChannelNoteStore {
	return new D1ChannelNoteStore(env.DB, channel, now);
}

function toNote(row: NoteRow): ChannelNote {
	return {
		number: row.number,
		body: row.body,
		createdBy: row.created_by,
		updatedBy: row.updated_by,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}
