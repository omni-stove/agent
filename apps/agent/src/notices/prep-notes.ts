import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";

/** How long a meeting's prep is kept: its button is pressed on the day of the agenda that offered it, if at all. */
export const PREP_NOTE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** The prep of one meeting a morning agenda wrote, as the thread Agent's SQLite table `meeting_prep_notes` holds it. */
export interface MeetingPrepNote {
	id: number;
	/** The morning agenda that wrote it. */
	noticeId: number;
	/** Who set the agenda: the only one it is shown to. */
	owner: ChatUser;
	/** The meeting's title, which its button is labelled with. */
	title: string;
	/** The prep as Markdown. */
	body: string;
	createdAt: number;
}

/**
 * The preps of meetings the thread's morning agendas wrote, over the thread Agent's SQLite table `meeting_prep_notes`
 * (schema in src/agents/thread-schema.ts). It only keeps them: whom they are shown to is the caller's to check.
 * Tests build one over node:sqlite.
 */
export class MeetingPrepNoteStore {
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
	 * Keeps the prep of a meeting the agenda `noticeId` of `owner` wrote, and drops the preps older than
	 * {@link PREP_NOTE_RETENTION_MS}.
	 */
	add(input: {
		noticeId: number;
		owner: ChatUser;
		title: string;
		body: string;
	}): MeetingPrepNote {
		const now = this.#now();
		this.#run(
			"DELETE FROM meeting_prep_notes WHERE created_at < ?",
			now - PREP_NOTE_RETENTION_MS,
		);
		const [row] = this.#run(
			"INSERT INTO meeting_prep_notes (notice_id, owner_platform, owner_user_id, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *",
			input.noticeId,
			input.owner.platform,
			input.owner.userId,
			input.title,
			input.body,
			now,
		);
		if (row === undefined) {
			throw new Error("meeting_prep_notes insert returned no row");
		}
		return toNote(row);
	}

	/** Returns the prep `id`, or `null` when there is none (it was never written, or is past its retention). */
	get(id: number): MeetingPrepNote | null {
		const [row] = this.#run(
			"SELECT * FROM meeting_prep_notes WHERE id = ? AND created_at >= ?",
			id,
			this.#now() - PREP_NOTE_RETENTION_MS,
		);
		return row === undefined ? null : toNote(row);
	}
}

function toNote(row: Record<string, SqlValue>): MeetingPrepNote {
	const platform = parsePlatform(String(row.owner_platform));
	if (platform === null) {
		throw new Error(
			`meeting prep ${row.id} belongs to an unknown platform ${row.owner_platform}`,
		);
	}
	return {
		id: Number(row.id),
		noticeId: Number(row.notice_id),
		owner: { platform, userId: String(row.owner_user_id) },
		title: String(row.title),
		body: String(row.body),
		createdAt: Number(row.created_at),
	};
}
