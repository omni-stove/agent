import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { LocaleSource } from "../i18n/locale";
import type {
	ChatUser,
	PlannerOption,
	PlannerQuestion,
	Platform,
	QuestionAnswer,
	QuestionLog,
	QuestionRecord,
	ReminderPause,
	RepoName,
	RequestRecord,
	RequestStatus,
} from "../types";
import { QuestionError } from "./errors";
import { questionWords } from "./messages";

type Row = Record<string, SqlValue>;

const QUESTION_COLUMNS =
	"request_id, question_id, question, options, recommended, answer_option, answer_text, answered_by_platform, answered_by_user_id, delegated, asked_at, answered_at";

/**
 * The thread Agent's requests and their questions, over its SQLite (schema in src/agents/thread-schema.ts).
 *
 * Every method runs synchronously, so a caller that reads a request's status and then writes sees no other
 * event of the thread in between. ThreadSession builds one over the thread Agent's storage; tests over node:sqlite.
 */
export class ThreadStore implements QuestionLog {
	readonly #run: SqlRun;
	readonly #now: () => number;
	readonly #locale: LocaleSource;

	/**
	 * @param run Executes one statement; see {@link SqlRun}. The schema must already be migrated.
	 * @param now Unix epoch milliseconds; `undefined` for `Date.now`.
	 * @param locale The thread's language, which the reasons of the errors it throws are in.
	 */
	constructor(
		run: SqlRun,
		now: (() => number) | undefined,
		locale: LocaleSource,
	) {
		this.#run = run;
		this.#now = now ?? Date.now;
		this.#locale = locale;
	}

	/** Returns the request, or `null` if the thread has none with this ID. */
	request(id: number): RequestRecord | null {
		const [row] = this.#run("SELECT * FROM requests WHERE id = ?", id);
		return row === undefined ? null : toRequest(row);
	}

	/** Returns the thread's newest request in `status`, or `null` if none is in it. */
	latestRequestIn(status: RequestStatus): RequestRecord | null {
		const [row] = this.#run(
			"SELECT * FROM requests WHERE status = ? ORDER BY id DESC LIMIT 1",
			status,
		);
		return row === undefined ? null : toRequest(row);
	}

	/** Returns the thread's newest request in any status, or `null` if the thread has none. */
	latestRequest(): RequestRecord | null {
		const [row] = this.#run("SELECT * FROM requests ORDER BY id DESC LIMIT 1");
		return row === undefined ? null : toRequest(row);
	}

	/**
	 * Returns the thread's newest request that has a parent issue and is not cancelled (one in `held` included),
	 * or `null` if there is none: the request whose issues the thread's progress is about.
	 */
	latestRequestWithIssue(): RequestRecord | null {
		const [row] = this.#run(
			"SELECT * FROM requests WHERE issue_number IS NOT NULL AND status <> 'cancelled' ORDER BY id DESC LIMIT 1",
		);
		return row === undefined ? null : toRequest(row);
	}

	/**
	 * Returns the thread's newest request filed as `repo`#`issueNumber`, or `null` if none is.
	 *
	 * `repo` is matched case-insensitively, as GitHub does: the planner sends the canonical name, while the
	 * stored one comes from the channel binding as someone typed it.
	 */
	requestForIssue(repo: string, issueNumber: number): RequestRecord | null {
		const [row] = this.#run(
			"SELECT * FROM requests WHERE repo = ? COLLATE NOCASE AND issue_number = ? ORDER BY id DESC LIMIT 1",
			repo,
			issueNumber,
		);
		return row === undefined ? null : toRequest(row);
	}

	/**
	 * Returns the thread's newest request whose parent issue is #`issueNumber` in any repo, or `null` if none is.
	 * For a user naming a request by its number alone, as a thread's requests normally share one repo.
	 */
	requestForIssueNumber(issueNumber: number): RequestRecord | null {
		const [row] = this.#run(
			"SELECT * FROM requests WHERE issue_number = ? ORDER BY id DESC LIMIT 1",
			issueNumber,
		);
		return row === undefined ? null : toRequest(row);
	}

	/**
	 * Makes `to` the requester of the request, only if `from` still is, so that a requester changed meanwhile by
	 * another turn is not overwritten. Reminders and handover cards read the requester when they are sent, so
	 * they go to `to` from then on.
	 *
	 * @returns The request, or `null` if it does not exist or its requester is no longer `from`.
	 */
	changeRequester(
		id: number,
		from: ChatUser,
		to: ChatUser,
	): RequestRecord | null {
		const [row] = this.#run(
			`UPDATE requests SET requested_by_platform = ?, requested_by_user_id = ?, updated_at = ?
			WHERE id = ? AND requested_by_platform = ? AND requested_by_user_id = ?
			RETURNING *`,
			to.platform,
			to.userId,
			this.#now(),
			id,
			from.platform,
			from.userId,
		);
		return row === undefined ? null : toRequest(row);
	}

	/** Returns how the request's reminders are paused, or `null` if they are not (or there is no such request). */
	reminderPause(id: number): ReminderPause | null {
		const [row] = this.#run(
			"SELECT reminders_paused_at, reminders_paused_until FROM requests WHERE id = ?",
			id,
		);
		return row === undefined ? null : toPause(row);
	}

	/**
	 * Pauses the request's reminders from now, replacing an earlier pause: until `until` (see
	 * {@link ReminderPause.until}), or until lifted when `until` is `null`.
	 *
	 * @returns The pause, or `null` if there is no such request.
	 */
	pauseReminders(id: number, until: number | null): ReminderPause | null {
		const [row] = this.#run(
			`UPDATE requests SET reminders_paused_at = ?, reminders_paused_until = ?
			WHERE id = ?
			RETURNING reminders_paused_at, reminders_paused_until`,
			this.#now(),
			until,
			id,
		);
		return row === undefined ? null : toPause(row);
	}

	/**
	 * Lifts the request's pause.
	 *
	 * @param until When given, the pause is lifted only if it still ends at `until`: the postponed reminder lifts
	 *   the pause it was scheduled for, and leaves alone one that replaced it.
	 * @returns The pause that was lifted, or `null` if there was none (or it was another one).
	 */
	liftReminderPause(id: number, until?: number): ReminderPause | null {
		const pause = this.reminderPause(id);
		if (pause === null || (until !== undefined && pause.until !== until)) {
			return null;
		}
		this.#run(
			"UPDATE requests SET reminders_paused_at = NULL, reminders_paused_until = NULL WHERE id = ?",
			id,
		);
		return pause;
	}

	/**
	 * Adds a request with no parent issue yet: in `planning` unless the thread already has one in `planning` or
	 * `waiting`, or in `held` always (a request in `held` starts nothing, so it neither waits for nor blocks the
	 * one being planned).
	 *
	 * Call it before creating the parent issue, so that two requests arriving together create one issue; then
	 * {@link attachIssue} on success, or move it to `cancelled` on failure.
	 *
	 * @param input `status` is the status to open it in; `planning` when omitted.
	 * @returns The new request, or `null` if it was to be planned and another request of the thread is still
	 *   being planned.
	 */
	openRequest(input: {
		repo: RepoName;
		delegateAll: boolean;
		requestedBy: ChatUser;
		status?: "planning" | "held";
	}): RequestRecord | null {
		const status = input.status ?? "planning";
		const now = this.#now();
		const [row] = this.#run(
			`INSERT INTO requests (repo, status, delegate_all, requested_by_platform, requested_by_user_id, created_at, updated_at)
			SELECT ?, ?, ?, ?, ?, ?, ?
			WHERE ? = 'held' OR NOT EXISTS (SELECT 1 FROM requests WHERE status IN ('planning', 'waiting'))
			RETURNING *`,
			input.repo,
			status,
			input.delegateAll ? 1 : 0,
			input.requestedBy.platform,
			input.requestedBy.userId,
			now,
			now,
			status,
		);
		return row === undefined ? null : toRequest(row);
	}

	/**
	 * Stores the parent issue of a request opened by {@link openRequest}.
	 *
	 * @returns The request, or `null` if it does not exist or already has a parent issue.
	 */
	attachIssue(id: number, issueNumber: number): RequestRecord | null {
		const [row] = this.#run(
			"UPDATE requests SET issue_number = ?, updated_at = ? WHERE id = ? AND issue_number IS NULL RETURNING *",
			issueNumber,
			this.#now(),
			id,
		);
		return row === undefined ? null : toRequest(row);
	}

	/**
	 * Moves a request from `from` to `to`, only if it is still in `from`. A request leaving `held` for `planning`
	 * or `waiting` moves only while no other request of the thread is in either, as {@link openRequest} keeps
	 * one request planned at a time.
	 *
	 * @returns Whether the request moved. `false` means another event moved it first, another request is being
	 *   planned (from `held`), or it does not exist, so the caller must not do what the transition guards.
	 */
	transition(id: number, from: RequestStatus, to: RequestStatus): boolean {
		const exclusive =
			from === "held" && (to === "planning" || to === "waiting");
		const rows = this.#run(
			`UPDATE requests SET status = ?, updated_at = ?
			WHERE id = ? AND status = ?
				AND (? = 0 OR NOT EXISTS (SELECT 1 FROM requests WHERE id <> ? AND status IN ('planning', 'waiting')))
			RETURNING id`,
			to,
			this.#now(),
			id,
			from,
			exclusive ? 1 : 0,
			id,
		);
		return rows.length > 0;
	}

	/** Returns whether a request of the thread other than `id` is in `planning` or `waiting`. */
	otherRequestPlanned(id: number): boolean {
		return (
			this.#run(
				"SELECT 1 FROM requests WHERE id <> ? AND status IN ('planning', 'waiting') LIMIT 1",
				id,
			).length > 0
		);
	}

	/**
	 * Remembers `messageId` as the request's question card, replacing the one posted before (a re-plan posts a
	 * new card). Call it after posting the card, so that a free-text answer can redraw it.
	 */
	rememberCard(requestId: number, messageId: string): void {
		this.#run(
			"UPDATE requests SET card_message_id = ? WHERE id = ?",
			messageId,
			requestId,
		);
	}

	/** Returns the chat message ID of the request's latest question card, or `null` if none was remembered. */
	cardMessageId(requestId: number): string | null {
		const [row] = this.#run(
			"SELECT card_message_id FROM requests WHERE id = ?",
			requestId,
		);
		const id = row?.card_message_id;
		return id === undefined || id === null ? null : String(id);
	}

	record(
		requestId: number,
		questions: readonly PlannerQuestion[],
	): QuestionRecord[] {
		validateQuestions(questions, this.#words());
		const ids = JSON.stringify(questions.map((question) => question.id));
		this.#run(
			"DELETE FROM questions WHERE request_id = ? AND question_id NOT IN (SELECT value FROM json_each(?))",
			requestId,
			ids,
		);
		const now = this.#now();
		for (const [position, question] of questions.entries()) {
			this.#run(
				`INSERT INTO questions (request_id, question_id, question, options, recommended, asked_at, position)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (request_id, question_id) DO UPDATE SET
					question = excluded.question,
					options = excluded.options,
					recommended = excluded.recommended,
					position = excluded.position`,
				requestId,
				question.id,
				question.question,
				JSON.stringify(question.options),
				question.recommended,
				now,
				position,
			);
		}
		// An answer naming an option the new plan dropped no longer means anything, so the question is asked again.
		this.#run(
			`UPDATE questions SET
				answer_option = NULL,
				answer_text = NULL,
				answered_by_platform = NULL,
				answered_by_user_id = NULL,
				delegated = 0,
				answered_at = NULL
			WHERE request_id = ?
				AND answer_option IS NOT NULL
				AND answer_option NOT IN (SELECT json_extract(value, '$.id') FROM json_each(options))`,
			requestId,
		);
		return this.list(requestId);
	}

	answer(input: {
		requestId: number;
		questionId: string;
		answer: QuestionAnswer;
		answeredBy: ChatUser;
	}): QuestionRecord {
		const words = this.#words();
		const question = this.#question(input.requestId, input.questionId);
		if (question === null) {
			throw new QuestionError(words.questionNotInRequest(input.questionId));
		}
		let optionId: string | null = null;
		let text: string | null = null;
		const { answer } = input;
		if (answer.kind === "option") {
			if (!question.options.some((option) => option.id === answer.optionId)) {
				const known = question.options.map((option) => option.id).join(", ");
				throw new QuestionError(
					words.unknownOption(question.questionId, answer.optionId, known),
				);
			}
			optionId = answer.optionId;
		} else if (answer.kind === "delegated") {
			optionId = question.recommended;
		} else {
			text = answer.text.trim();
			if (text === "") {
				throw new QuestionError(words.blankText);
			}
		}
		const [row] = this.#run(
			`UPDATE questions SET
				answer_option = ?,
				answer_text = ?,
				answered_by_platform = ?,
				answered_by_user_id = ?,
				delegated = ?,
				answered_at = ?
			WHERE request_id = ? AND question_id = ?
			RETURNING ${QUESTION_COLUMNS}`,
			optionId,
			text,
			input.answeredBy.platform,
			input.answeredBy.userId,
			answer.kind === "delegated" ? 1 : 0,
			this.#now(),
			input.requestId,
			input.questionId,
		);
		if (row === undefined) {
			throw new Error(
				`question ${input.questionId} of request ${input.requestId} vanished while being answered`,
			);
		}
		return toQuestion(row);
	}

	list(requestId: number): QuestionRecord[] {
		return this.#run(
			`SELECT ${QUESTION_COLUMNS} FROM questions WHERE request_id = ? ORDER BY position, rowid`,
			requestId,
		).map(toQuestion);
	}

	#question(requestId: number, questionId: string): QuestionRecord | null {
		const [row] = this.#run(
			`SELECT ${QUESTION_COLUMNS} FROM questions WHERE request_id = ? AND question_id = ?`,
			requestId,
			questionId,
		);
		return row === undefined ? null : toQuestion(row);
	}

	#words() {
		return questionWords(this.#locale());
	}
}

function validateQuestions(
	questions: readonly PlannerQuestion[],
	words: ReturnType<typeof questionWords>,
): void {
	const ids = new Set<string>();
	for (const question of questions) {
		if (question.id === "") {
			throw new QuestionError(words.questionWithoutId);
		}
		if (ids.has(question.id)) {
			throw new QuestionError(words.repeatedQuestionId(question.id));
		}
		ids.add(question.id);
		if (question.options.length === 0) {
			throw new QuestionError(words.questionWithoutOptions(question.id));
		}
		const optionIds = new Set(question.options.map((option) => option.id));
		if (optionIds.size !== question.options.length) {
			throw new QuestionError(words.repeatedOptionIds(question.id));
		}
		if (!optionIds.has(question.recommended)) {
			throw new QuestionError(
				words.recommendationNotAnOption(question.id, question.recommended),
			);
		}
	}
}

function toRequest(row: Row): RequestRecord {
	return {
		id: Number(row.id),
		repo: String(row.repo) as RepoName,
		issueNumber: row.issue_number === null ? null : Number(row.issue_number),
		status: String(row.status) as RequestStatus,
		delegateAll: Number(row.delegate_all) === 1,
		requestedBy: {
			platform: String(row.requested_by_platform) as Platform,
			userId: String(row.requested_by_user_id),
		},
		createdAt: Number(row.created_at),
		updatedAt: Number(row.updated_at),
	};
}

function toPause(row: Row): ReminderPause | null {
	if (row.reminders_paused_at === null) {
		return null;
	}
	return {
		since: Number(row.reminders_paused_at),
		until:
			row.reminders_paused_until === null
				? null
				: Number(row.reminders_paused_until),
	};
}

function toQuestion(row: Row): QuestionRecord {
	const answeredAt = row.answered_at;
	return {
		requestId: Number(row.request_id),
		questionId: String(row.question_id),
		question: String(row.question),
		options: JSON.parse(String(row.options)) as PlannerOption[],
		recommended: String(row.recommended),
		askedAt: Number(row.asked_at),
		answer:
			answeredAt === null
				? null
				: {
						optionId:
							row.answer_option === null ? null : String(row.answer_option),
						text: row.answer_text === null ? null : String(row.answer_text),
						answeredBy: {
							platform: String(row.answered_by_platform) as Platform,
							userId: String(row.answered_by_user_id),
						},
						delegated: Number(row.delegated) === 1,
						answeredAt: Number(answeredAt),
					},
	};
}
