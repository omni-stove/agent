import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";

/** Where a notice is posted: the thread it was asked in, or the top level of that thread's bound channel. */
export type NoticeDestination = "thread" | "channel";

/**
 * What a notice sends: `text`, the text the user asked to be reminded of; `agenda`, the day's events (and due
 * to-dos) read from the calendar of who asked (`reminder`'s `set` with `agenda`).
 */
export type NoticeContent = "text" | "agenda";

/** A reminder a thread's user asked for, as the thread Agent's SQLite table `notices` holds it. */
export interface Notice {
	id: number;
	createdBy: ChatUser;
	/** Who is mentioned when it is sent, at least one: who asked unless they named others. */
	recipients: ChatUser[];
	/** What the user asked to be reminded of; for an `agenda`, the name it was listed by when it was set. */
	text: string;
	content: NoticeContent;
	destination: NoticeDestination;
	/** When a one-time notice is sent (Unix epoch milliseconds); `null` for a recurring one. */
	onceAt: number | null;
	/** A recurring notice's five-field cron rule in JST; `null` for a one-time one. */
	rule: string | null;
	/** When it is sent next (Unix epoch milliseconds); `null` once nothing is left to send. */
	nextAt: number | null;
	/** The Agent's schedule for {@link nextAt}; `null` while none is made. */
	scheduleId: string | null;
	cancelledAt: number | null;
	createdAt: number;
}

/**
 * The thread's reminders, over the thread Agent's SQLite table `notices` (schema in src/agents/thread-schema.ts). It
 * only records them: scheduling is left to the caller. Tests build one over node:sqlite.
 */
export class NoticeStore {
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
	 * Records a reminder due at `nextAt`, with no schedule yet ({@link scheduled} records it once made).
	 *
	 * @param input Exactly one of `onceAt` and `rule`. `recipients` defaults to `createdBy` alone when left out or
	 *   empty; `content` defaults to `text`.
	 */
	create(input: {
		createdBy: ChatUser;
		recipients?: readonly ChatUser[];
		text: string;
		content?: NoticeContent;
		destination: NoticeDestination;
		onceAt: number | null;
		rule: string | null;
		nextAt: number;
	}): Notice {
		const recipients =
			input.recipients === undefined || input.recipients.length === 0
				? [input.createdBy]
				: input.recipients;
		const [row] = this.#run(
			"INSERT INTO notices (created_by_platform, created_by_user_id, recipients, text, content, destination, once_at, rule, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
			input.createdBy.platform,
			input.createdBy.userId,
			JSON.stringify(
				recipients.map((user) => ({
					platform: user.platform,
					userId: user.userId,
				})),
			),
			input.text,
			input.content ?? "text",
			input.destination,
			input.onceAt,
			input.rule,
			input.nextAt,
			this.#now(),
		);
		return toNotice(required(row, "insert"));
	}

	/** Returns the reminder `id`, cancelled or not, or `null` if there is none. */
	get(id: number): Notice | null {
		const [row] = this.#run("SELECT * FROM notices WHERE id = ?", id);
		return row === undefined ? null : toNotice(row);
	}

	/** Returns the reminders not cancelled that have a time left to send, the soonest first. */
	active(): Notice[] {
		return this.#run(
			"SELECT * FROM notices WHERE next_at IS NOT NULL AND cancelled_at IS NULL ORDER BY next_at, id",
		).map(toNotice);
	}

	/**
	 * Records that `scheduleId` sends the reminder `id` at `nextAt`, replacing what it was due at before. A cancelled
	 * reminder is left as it is.
	 */
	scheduled(id: number, nextAt: number, scheduleId: string): void {
		this.#run(
			"UPDATE notices SET next_at = ?, schedule_id = ? WHERE id = ? AND cancelled_at IS NULL",
			nextAt,
			scheduleId,
			id,
		);
	}

	/** Records that the reminder `id` has nothing left to send. */
	finished(id: number): void {
		this.#run(
			"UPDATE notices SET next_at = NULL, schedule_id = NULL WHERE id = ?",
			id,
		);
	}

	/**
	 * Cancels the reminder `id`, unless it is cancelled already.
	 *
	 * @returns The reminder as it was before, whose `scheduleId` the caller cancels; `null` if there is no such
	 *   reminder or it was cancelled already.
	 */
	cancel(id: number): Notice | null {
		const before = this.get(id);
		if (before === null || before.cancelledAt !== null) {
			return null;
		}
		this.#run(
			"UPDATE notices SET cancelled_at = ?, next_at = NULL, schedule_id = NULL WHERE id = ? AND cancelled_at IS NULL",
			this.#now(),
			id,
		);
		return before;
	}

	/** Removes the reminder `id`, for one whose schedule could not be made. */
	remove(id: number): void {
		this.#run("DELETE FROM notices WHERE id = ?", id);
	}
}

function toNotice(row: Record<string, SqlValue>): Notice {
	const platform = parsePlatform(String(row.created_by_platform));
	if (platform === null) {
		throw new Error(
			`notice ${row.id} was asked on an unknown platform ${row.created_by_platform}`,
		);
	}
	const createdBy: ChatUser = {
		platform,
		userId: String(row.created_by_user_id),
	};
	const recipients = parseUsers(row.recipients);
	return {
		id: Number(row.id),
		createdBy,
		recipients: recipients.length === 0 ? [createdBy] : recipients,
		text: String(row.text),
		content: row.content === "agenda" ? "agenda" : "text",
		destination: row.destination === "channel" ? "channel" : "thread",
		onceAt: nullableNumber(row.once_at),
		rule: row.rule === null ? null : String(row.rule),
		nextAt: nullableNumber(row.next_at),
		scheduleId: row.schedule_id === null ? null : String(row.schedule_id),
		cancelledAt: nullableNumber(row.cancelled_at),
		createdAt: Number(row.created_at),
	};
}

function parseUsers(value: SqlValue | undefined): ChatUser[] {
	let items: unknown;
	try {
		items = JSON.parse(String(value));
	} catch {
		return [];
	}
	if (!Array.isArray(items)) {
		return [];
	}
	return items.flatMap((item): ChatUser[] => {
		if (typeof item !== "object" || item === null) {
			return [];
		}
		const { platform, userId } = item as Record<string, unknown>;
		const parsed = parsePlatform(String(platform));
		return parsed === null || typeof userId !== "string" || userId === ""
			? []
			: [{ platform: parsed, userId }];
	});
}

function nullableNumber(value: SqlValue | undefined): number | null {
	return value === null || value === undefined ? null : Number(value);
}

function required(
	row: Record<string, SqlValue> | undefined,
	operation: string,
): Record<string, SqlValue> {
	if (row === undefined) {
		throw new Error(`notices ${operation} returned no row`);
	}
	return row;
}
