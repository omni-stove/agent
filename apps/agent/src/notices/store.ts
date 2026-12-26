import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { TimeZone } from "../i18n/time-zone";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";

/** Where a notice is posted: the thread it was asked in, or the top level of that thread's bound channel. */
export type NoticeDestination = "thread" | "channel";

/**
 * What a notice sends: `text`, the text the user asked to be reminded of; `agenda`, the day's events (and due
 * to-dos) read from the calendar of who asked (`reminder`'s `set` with `agenda`); `prompt`, what running its text as
 * a prompt, as who asked, finds to tell (`reminder`'s `set` with `prompt`); `weekly_report`, the draft of the weekly
 * report of who asked, written from their week (`reminder`'s `set` with `weekly_report`).
 */
export type NoticeContent = "text" | "agenda" | "prompt" | "weekly_report";

const CONTENTS: readonly NoticeContent[] = [
	"text",
	"agenda",
	"prompt",
	"weekly_report",
];

/** A reminder a thread's user asked for, as the thread Agent's SQLite table `notices` holds it. */
export interface Notice {
	id: number;
	createdBy: ChatUser;
	/**
	 * Who is mentioned when it is sent: for a `text` or an `agenda`, at least one, who asked unless they named others;
	 * for a `prompt`, only the people named, none when no one was.
	 */
	recipients: ChatUser[];
	/**
	 * What the user asked to be reminded of; for an `agenda` or a `weekly_report`, the name it was listed by when it
	 * was set; for a `prompt`, the prompt that is run.
	 */
	text: string;
	content: NoticeContent;
	destination: NoticeDestination;
	/** `true` when a send falling on a Japanese day off is skipped and the next one falls on a day that is not. */
	skipHolidays: boolean;
	/**
	 * For a `prompt`: what its latest run that had something to tell returned; for a `weekly_report`, its latest post;
	 * `null` until one has.
	 */
	lastResult: string | null;
	/** For a `prompt` or a `weekly_report`: when it last ran (Unix epoch milliseconds); `null` until it has. */
	lastRunAt: number | null;
	/**
	 * For a `prompt` or a `weekly_report`: the results whose post failed, oldest first, posted again without running or
	 * drafting again.
	 */
	unpostedResults: string[];
	/**
	 * For a `weekly_report`: the public channels (IDs, mentions or names) whose posts by who asked it is written from.
	 */
	channels: string[];
	/** For an `agenda`: `true` when it offers who set it the prep of the day's meetings that have a past record. */
	meetingPrep: boolean;
	/** When a one-time notice is sent (Unix epoch milliseconds); `null` for a recurring one. */
	onceAt: number | null;
	/** A recurring notice's five-field cron rule in {@link timeZone}; `null` for a one-time one. */
	rule: string | null;
	/** The time zone of who asked when they did, which the rule and the day of an agenda are read in. */
	timeZone: TimeZone;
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
	 * @param input Exactly one of `onceAt` and `rule`. `content` defaults to `text`. `recipients` defaults to
	 *   `createdBy` alone when left out or empty, except for a `prompt`, which then mentions no one. `skipHolidays`
	 *   defaults to `false`. `channels` (a `weekly_report`'s) defaults to none, and `meetingPrep` (an `agenda`'s) to
	 *   `false`.
	 */
	create(input: {
		createdBy: ChatUser;
		recipients?: readonly ChatUser[];
		text: string;
		content?: NoticeContent;
		destination: NoticeDestination;
		onceAt: number | null;
		rule: string | null;
		timeZone: TimeZone;
		nextAt: number;
		skipHolidays?: boolean;
		channels?: readonly string[];
		meetingPrep?: boolean;
	}): Notice {
		const content = input.content ?? "text";
		const recipients =
			input.recipients === undefined || input.recipients.length === 0
				? content === "prompt"
					? []
					: [input.createdBy]
				: input.recipients;
		const [row] = this.#run(
			"INSERT INTO notices (created_by_platform, created_by_user_id, recipients, text, content, destination, once_at, rule, time_zone, next_at, skip_holidays, channels, meeting_prep, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
			input.createdBy.platform,
			input.createdBy.userId,
			JSON.stringify(
				recipients.map((user) => ({
					platform: user.platform,
					userId: user.userId,
				})),
			),
			input.text,
			content,
			input.destination,
			input.onceAt,
			input.rule,
			input.timeZone,
			input.nextAt,
			input.skipHolidays === true ? 1 : 0,
			JSON.stringify(input.channels ?? []),
			input.meetingPrep === true ? 1 : 0,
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

	/** Returns how many of the thread's `prompt` reminders are not cancelled and have a time left to run. */
	activePrompts(): number {
		const [row] = this.#run(
			"SELECT COUNT(*) AS count FROM notices WHERE content = 'prompt' AND next_at IS NOT NULL AND cancelled_at IS NULL",
		);
		return Number(row?.count ?? 0);
	}

	/**
	 * Records that the `prompt` reminder `id` ran at `at` and returned `result`. A result to tell becomes its
	 * `lastResult` and is queued last in `unpostedResults` until {@link posted} takes it off; `null` keeps the
	 * `lastResult` it had, so that the next run is still compared with what was last found.
	 */
	ran(id: number, result: string | null, at: number): void {
		if (result === null) {
			this.#run("UPDATE notices SET last_run_at = ? WHERE id = ?", at, id);
			return;
		}
		const before = this.get(id);
		if (before === null) {
			return;
		}
		this.#run(
			"UPDATE notices SET last_run_at = ?, last_result = ?, unposted_results = ? WHERE id = ?",
			at,
			result,
			JSON.stringify([...before.unpostedResults, result]),
			id,
		);
	}

	/** Records that the oldest of the `prompt` reminder `id`'s `unpostedResults` was posted. */
	posted(id: number): void {
		const before = this.get(id);
		if (before === null) {
			return;
		}
		this.#run(
			"UPDATE notices SET unposted_results = ? WHERE id = ?",
			JSON.stringify(before.unpostedResults.slice(1)),
			id,
		);
	}

	/** Drops the `prompt` reminder `id`'s `unpostedResults`, for posts given up on. */
	dropUnposted(id: number): void {
		this.#run("UPDATE notices SET unposted_results = '[]' WHERE id = ?", id);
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
	const content =
		CONTENTS.find((each) => each === row.content) ?? ("text" as const);
	return {
		id: Number(row.id),
		createdBy,
		recipients:
			recipients.length === 0 && content !== "prompt"
				? [createdBy]
				: recipients,
		text: String(row.text),
		content,
		destination: row.destination === "channel" ? "channel" : "thread",
		skipHolidays: Number(row.skip_holidays ?? 0) === 1,
		lastResult:
			row.last_result === null || row.last_result === undefined
				? null
				: String(row.last_result),
		lastRunAt: nullableNumber(row.last_run_at),
		unpostedResults: parseStrings(row.unposted_results),
		channels: parseStrings(row.channels),
		meetingPrep: Number(row.meeting_prep ?? 0) === 1,
		onceAt: nullableNumber(row.once_at),
		rule: row.rule === null ? null : String(row.rule),
		timeZone: String(row.time_zone),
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

function parseStrings(value: SqlValue | undefined): string[] {
	let items: unknown;
	try {
		items = JSON.parse(String(value ?? "[]"));
	} catch {
		return [];
	}
	return Array.isArray(items)
		? items.filter(
				(item): item is string => typeof item === "string" && item !== "",
			)
		: [];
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
