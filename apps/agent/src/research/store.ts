import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { ChatUser } from "../types";
import { parsePlatform } from "../users/registry";

/** Where a background research request is: `running` until its summary is posted (`done`) or it gave up. */
export type ResearchStatus = "running" | "done" | "failed" | "cancelled";

/** Where one question of a request is. */
export type ResearchQuestionStatus =
	| "pending"
	| "running"
	| "answered"
	| "failed";

/** A background research request, as the thread's `research_requests` holds it. */
export interface ResearchRequest {
	id: number;
	requestedBy: ChatUser;
	/** What the requester wants to know overall, which the summary answers. */
	topic: string;
	status: ResearchStatus;
	/** Unix epoch milliseconds. */
	createdAt: number;
	finishedAt: number | null;
}

/** One question of a {@link ResearchRequest}, as the thread's `research_questions` holds it. */
export interface ResearchQuestion {
	position: number;
	question: string;
	status: ResearchQuestionStatus;
	/** Only when `answered`. */
	answer: string | null;
	/** The URLs the answer relies on. */
	sources: string[];
	/** Why it failed; only when `failed`. */
	error: string | null;
	/** Unix epoch milliseconds of its last change; for a `running` one, when it was taken up. */
	updatedAt: number;
}

/**
 * The thread's background research, over the thread Agent's SQLite tables `research_requests` and
 * `research_questions` (schema in src/agents/thread-schema.ts). It only records: running the questions, scheduling
 * and posting are left to `BackgroundResearch`. Tests build one over node:sqlite.
 */
export class ResearchStore {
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

	/** Records a `running` request with its questions, all `pending`, in the order given. */
	create(input: {
		requestedBy: ChatUser;
		topic: string;
		questions: readonly string[];
	}): ResearchRequest {
		const now = this.#now();
		const [row] = this.#run(
			"INSERT INTO research_requests (requested_by_platform, requested_by_user_id, topic, status, created_at, updated_at) VALUES (?, ?, ?, 'running', ?, ?) RETURNING *",
			input.requestedBy.platform,
			input.requestedBy.userId,
			input.topic,
			now,
			now,
		);
		if (row === undefined) {
			throw new Error("research_requests insert returned no row");
		}
		const request = toRequest(row);
		for (const [position, question] of input.questions.entries()) {
			this.#run(
				"INSERT INTO research_questions (request_id, position, question, status, updated_at) VALUES (?, ?, ?, 'pending', ?)",
				request.id,
				position,
				question,
				now,
			);
		}
		return request;
	}

	/** Returns the request `id`, or `null` if there is none. */
	get(id: number): ResearchRequest | null {
		const [row] = this.#run("SELECT * FROM research_requests WHERE id = ?", id);
		return row === undefined ? null : toRequest(row);
	}

	/** Returns the questions of request `id`, in order. */
	questions(id: number): ResearchQuestion[] {
		return this.#run(
			"SELECT * FROM research_questions WHERE request_id = ? ORDER BY position",
			id,
		).map(toQuestion);
	}

	/** Returns the thread's `running` request, the latest if there are several; `null` if there is none. */
	running(): ResearchRequest | null {
		const [row] = this.#run(
			"SELECT * FROM research_requests WHERE status = 'running' ORDER BY id DESC LIMIT 1",
		);
		return row === undefined ? null : toRequest(row);
	}

	/**
	 * Takes up the questions at `positions` of request `id` that are `pending`, or `running` but taken up at or before
	 * `staleBefore` (by a run that never ended), making them `running` from now.
	 *
	 * @returns The positions taken up, in the order given.
	 */
	claim(
		id: number,
		positions: readonly number[],
		staleBefore: number,
	): number[] {
		const now = this.#now();
		return positions.filter(
			(position) =>
				this.#run(
					`UPDATE research_questions SET status = 'running', updated_at = ?
					WHERE request_id = ? AND position = ?
						AND (status = 'pending' OR (status = 'running' AND updated_at <= ?))
					RETURNING position`,
					now,
					id,
					position,
					staleBefore,
				).length > 0,
		);
	}

	/** Records the answer of a `running` question; one no longer `running` is left as it is. */
	answer(
		id: number,
		position: number,
		answer: string,
		sources: readonly string[],
	): void {
		this.#run(
			"UPDATE research_questions SET status = 'answered', answer = ?, sources = ?, error = NULL, updated_at = ? WHERE request_id = ? AND position = ? AND status = 'running'",
			answer,
			JSON.stringify(sources),
			this.#now(),
			id,
			position,
		);
	}

	/** Records why a `running` question failed; one no longer `running` is left as it is. */
	fail(id: number, position: number, error: string): void {
		this.#run(
			"UPDATE research_questions SET status = 'failed', error = ?, updated_at = ? WHERE request_id = ? AND position = ? AND status = 'running'",
			error,
			this.#now(),
			id,
			position,
		);
	}

	/** Fails every question of request `id` that is not answered or failed yet, with `error`. */
	expire(id: number, error: string): void {
		this.#run(
			"UPDATE research_questions SET status = 'failed', error = ?, updated_at = ? WHERE request_id = ? AND status IN ('pending', 'running')",
			error,
			this.#now(),
			id,
		);
	}

	/**
	 * Ends request `id` as `status`, unless it has ended already.
	 *
	 * @returns `false` if it was not `running`.
	 */
	finish(id: number, status: Exclude<ResearchStatus, "running">): boolean {
		const now = this.#now();
		return (
			this.#run(
				"UPDATE research_requests SET status = ?, finished_at = ?, updated_at = ? WHERE id = ? AND status = 'running' RETURNING id",
				status,
				now,
				now,
				id,
			).length > 0
		);
	}

	/**
	 * Fails the `running` requests made before `before`, whose notices were all lost, so that they stop holding the
	 * thread.
	 *
	 * @returns Their IDs.
	 */
	abandon(before: number): number[] {
		const now = this.#now();
		return this.#run(
			"UPDATE research_requests SET status = 'failed', finished_at = ?, updated_at = ? WHERE status = 'running' AND created_at < ? RETURNING id",
			now,
			now,
			before,
		).map((row) => Number(row.id));
	}
}

function toRequest(row: Record<string, SqlValue>): ResearchRequest {
	const platform = parsePlatform(String(row.requested_by_platform));
	if (platform === null) {
		throw new Error(
			`research request ${row.id} was asked on an unknown platform ${row.requested_by_platform}`,
		);
	}
	return {
		id: Number(row.id),
		requestedBy: { platform, userId: String(row.requested_by_user_id) },
		topic: String(row.topic),
		status: parseStatus(row.status),
		createdAt: Number(row.created_at),
		finishedAt: row.finished_at === null ? null : Number(row.finished_at),
	};
}

function parseStatus(value: SqlValue | undefined): ResearchStatus {
	switch (value) {
		case "running":
		case "done":
		case "failed":
		case "cancelled":
			return value;
		default:
			throw new Error(`unknown research status ${String(value)}`);
	}
}

function toQuestion(row: Record<string, SqlValue>): ResearchQuestion {
	return {
		position: Number(row.position),
		question: String(row.question),
		status: parseQuestionStatus(row.status),
		answer: row.answer === null ? null : String(row.answer),
		sources: parseSources(row.sources),
		error: row.error === null ? null : String(row.error),
		updatedAt: Number(row.updated_at),
	};
}

function parseQuestionStatus(
	value: SqlValue | undefined,
): ResearchQuestionStatus {
	switch (value) {
		case "pending":
		case "running":
		case "answered":
		case "failed":
			return value;
		default:
			throw new Error(`unknown research question status ${String(value)}`);
	}
}

function parseSources(value: SqlValue | undefined): string[] {
	let items: unknown;
	try {
		items = JSON.parse(String(value));
	} catch {
		return [];
	}
	return Array.isArray(items)
		? items.filter((item): item is string => typeof item === "string")
		: [];
}
