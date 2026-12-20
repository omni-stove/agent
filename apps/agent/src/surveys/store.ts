import { parsePlatform } from "../chat/platforms";
import { parseLocale } from "../i18n/locale";
import {
	HELD_SURVEY_STATUSES,
	type HeldSurveyStatus,
	isHeldSurveyStatus,
	type NewSurvey,
	type NewSurveyTarget,
	type Survey,
	type SurveyAnswer,
	type SurveyAnswerInput,
	type SurveyAnswerOutcome,
	type SurveyAnswerType,
	type SurveyPost,
	type SurveyRecipient,
	type SurveyRecipientKind,
	type SurveyRevision,
	type SurveyStatus,
	type SurveyTarget,
	type SurveyVisibility,
} from "./types";

/**
 * The questions, whom they ask and their answers, kept in D1 (migrations/0037_surveys.sql).
 *
 * Every change of a question's status checks, in the same statement, the status it moves from and that no other
 * process holds it, so that two processes at once never send or close one question twice. An answer is written only
 * while its question is `open` and before its deadline, and only for a person asked and not taken off, checked in the
 * statement that writes it.
 */
export interface SurveyStore {
	/**
	 * Creates a question at `pending` with whom it asks.
	 *
	 * @throws If `input` does not fit (a blank question, options that do not fit its answer type, a reminder not before
	 *   the deadline, no one to ask, a platform other than Slack).
	 */
	create(input: NewSurvey): Promise<Survey>;
	/** Returns the question `id`, or `null`. */
	find(id: number): Promise<Survey | null>;
	/** Returns the newest question at `pending` asked in the Chat SDK thread `threadId`, or `null`. */
	pendingInThread(threadId: string): Promise<Survey | null>;
	/**
	 * Returns up to `limit` questions asked in the Chat SDK thread `threadId`, at any status but `superseded`, the newest
	 * first. The `survey` conversation tool reads it to find the question a call is about.
	 */
	inThread(input: { threadId: string; limit: number }): Promise<Survey[]>;
	/**
	 * Records the confirmation card posted for the pending question `id`.
	 *
	 * @returns The question as it now is, or `null` if it is not recorded or no longer `pending`.
	 */
	setConfirmationMessage(input: {
		id: number;
		messageId: string;
	}): Promise<Survey | null>;
	/**
	 * Moves the question `id` from `from` to `to`.
	 *
	 * With `lease`, it has to be the one holding the question, which keeps holding it while `to` is one of
	 * {@link HELD_SURVEY_STATUSES}; without, no process may hold it. With `holdMs`, a new lease is taken for that many
	 * milliseconds, `to` having to be one of {@link HELD_SURVEY_STATUSES}. A lease that ran out holds nothing.
	 * `questionPost` records the question card when moving to `open`, and `mentions` whom it mentioned; reaching `open`
	 * sets the time it was sent, and reaching `closed` or `cancelled` the time it ended. With `deadlineBy`, it moves only
	 * while its deadline is at or before that time, so that a deadline moved later after it was read keeps it.
	 *
	 * @returns The question as it now is, or `null` (nothing changed) if it is not recorded, not at `from`, held by
	 *   another process, or its deadline is after `deadlineBy`.
	 * @throws If `holdMs` is given with a `to` no lease is held at.
	 */
	advance(input: {
		id: number;
		from: SurveyStatus;
		to: SurveyStatus;
		lease?: string;
		holdMs?: number;
		questionPost?: SurveyPost;
		mentions?: readonly SurveyRecipient[];
		deadlineBy?: number;
	}): Promise<Survey | null>;
	/**
	 * Takes over the question `id` left at one of {@link HELD_SURVEY_STATUSES} by a process whose lease ran out, holding
	 * it for `leaseMs` milliseconds from now.
	 *
	 * @returns The question with its new lease, or `null` if it is not recorded, not at such a status, or still held.
	 */
	claim(input: { id: number; leaseMs: number }): Promise<Survey | null>;
	/**
	 * Lets go of the question `id` held with `lease`.
	 *
	 * @returns The question as it now is, or `null` if `lease` does not hold it.
	 */
	release(input: { id: number; lease: string }): Promise<Survey | null>;
	/**
	 * Returns up to `limit` questions at one of {@link HELD_SURVEY_STATUSES} (or those of them in `statuses`) that no
	 * process holds at `now`, the least recently changed first.
	 */
	stalled(input: {
		now: number;
		limit: number;
		statuses?: readonly HeldSurveyStatus[];
	}): Promise<Survey[]>;
	/** Returns up to `limit` `open` questions whose deadline is at or before `now`, the earliest deadline first. */
	pastDeadline(input: { now: number; limit: number }): Promise<Survey[]>;
	/**
	 * Returns up to `limit` `open` questions whose reminder is due at `now` and not sent yet, before their deadline, the
	 * earliest reminder first.
	 */
	remindersDue(input: { now: number; limit: number }): Promise<Survey[]>;
	/**
	 * Records that the reminder of the `open` question `id` is being sent now, before it is sent, so that it is sent
	 * once.
	 *
	 * @returns Whether it is to be sent: `false` when it was sent already, or the question is not `open`.
	 */
	markReminded(id: number): Promise<boolean>;
	/**
	 * Records, before it is posted, that the process holding the question `id` with `lease` is posting its question
	 * card (at `sending`) or its results (at `closing`), so that no process posts it twice.
	 *
	 * @returns Whether to post: `false` when a process began posting it before, or `lease` does not hold it at that status.
	 */
	markPosting(input: {
		id: number;
		lease: string;
		post: "question" | "results";
	}): Promise<boolean>;
	/**
	 * Returns up to `limit` `open` questions that no process holds at `now`, that every person still asked answered and
	 * that wait on no card adding people ({@link SurveyStore.awaitingAdditions}), the oldest first.
	 */
	allAnswered(input: { now: number; limit: number }): Promise<Survey[]>;
	/**
	 * Returns the people a card adding them to the question `id` was posted for and not pressed yet; while there are any,
	 * it is not closed for everyone asked having answered.
	 */
	awaitingAdditions(id: number): Promise<string[]>;
	/** Stops waiting on adding `userIds` to the question `id`, as the card adding them could not be posted. */
	stopAwaiting(input: {
		id: number;
		userIds: readonly string[];
	}): Promise<void>;
	/**
	 * Returns whom the question card of `id` mentioned when it was sent, or `null` when that is not recorded: before it
	 * was sent, or for a question sent before it was kept.
	 */
	questionMentions(id: number): Promise<SurveyRecipient[] | null>;
	/** Deletes the answers to the `closed` question `id` whose results show only counts, so none is tied to a person. */
	forgetAnswers(id: number): Promise<void>;
	/**
	 * Changes the `open` question `id` that no process holds: its text, answer type, options, visibility, deadline and
	 * reminder, and whom it asks. A person added again after being taken off is asked again with their earlier answer.
	 * Answers keep the option texts they chose. The text, answer type, options and visibility change only while no one
	 * still asked has answered.
	 *
	 * `awaiting` are the people a card adding them is about to be posted for, who are waited on
	 * ({@link SurveyStore.awaitingAdditions}) from the same change; the people `revision.addTargets` adds are no longer.
	 *
	 * @returns The question as it now is, or `null` (nothing changed) if it is not recorded, not `open`, held, or
	 *   answered while the revision changes what is asked.
	 * @throws If `revision` does not fit the question (options for free text, a reminder not before the deadline).
	 */
	revise(input: {
		id: number;
		revision: SurveyRevision;
		awaiting?: readonly string[];
	}): Promise<Survey | null>;
	/**
	 * Records that `userIds` among those asked by the question `id` were mentioned with it at `at`; one mentioned before
	 * keeps their time.
	 *
	 * @returns Those of `userIds` whose time it recorded: the ones not mentioned before.
	 */
	markNotified(input: {
		id: number;
		userIds: readonly string[];
		at: number;
	}): Promise<string[]>;
	/**
	 * Undoes {@link SurveyStore.markNotified} for those of `userIds` whose time is `at`, as telling them failed, so that
	 * they are told when it is tried again.
	 */
	unmarkNotified(input: {
		id: number;
		userIds: readonly string[];
		at: number;
	}): Promise<void>;
	/** Returns the recipients the requester named for the question `id`, in the order they were given. */
	recipients(id: number): Promise<SurveyRecipient[]>;
	/** Returns everyone the question `id` asks or asked, taken off or not, in the order they were added. */
	targets(id: number): Promise<SurveyTarget[]>;
	/** Returns the answers to the question `id` of those still asked, the earliest answered first. */
	answers(id: number): Promise<SurveyAnswer[]>;
	/** Records `userId`'s answer to the question `id`, replacing their earlier one. */
	answer(input: {
		id: number;
		userId: string;
		answer: SurveyAnswerInput;
	}): Promise<SurveyAnswerOutcome>;
}

interface SurveyRow {
	id: number;
	platform: string;
	requester_id: string;
	thread_id: string;
	confirmation_message_id: string | null;
	channel_id: string;
	question_message_id: string | null;
	question_thread_id: string | null;
	question: string;
	answer_type: SurveyAnswerType;
	options: string;
	visibility: SurveyVisibility;
	deadline_at: number;
	remind_at: number | null;
	reminded_at: number | null;
	locale: string;
	time_zone: string;
	status: SurveyStatus;
	lease_token: string | null;
	lease_until: number | null;
	created_at: number;
	updated_at: number;
	sent_at: number | null;
	ended_at: number | null;
}

interface TargetRow {
	survey_id: number;
	user_id: string;
	via_kind: SurveyRecipientKind | null;
	via_id: string | null;
	notified_at: number | null;
	removed_at: number | null;
}

interface AnswerRow {
	survey_id: number;
	user_id: string;
	choices: string | null;
	text: string | null;
	answered_at: number;
}

const SURVEY_COLUMNS =
	"id, platform, requester_id, thread_id, confirmation_message_id, channel_id, question_message_id, question_thread_id, question, answer_type, options, visibility, deadline_at, remind_at, reminded_at, locale, time_zone, status, lease_token, lease_until, created_at, updated_at, sent_at, ended_at";

const TARGET_COLUMNS =
	"survey_id, user_id, via_kind, via_id, notified_at, removed_at";

const ANSWER_COLUMNS = "survey_id, user_id, choices, text, answered_at";

/**
 * The people a question waits on after a change, as an SQL expression of its two parameters: the JSON arrays of the user
 * IDs no longer waited on and of those waited on from now.
 */
const AWAITING_AFTER = `(SELECT json_group_array(value) FROM (
	SELECT value FROM json_each(awaiting_additions) WHERE value NOT IN (SELECT value FROM json_each(?))
	UNION SELECT value FROM json_each(?)
))`;

const HELD_STATUSES_SQL = HELD_SURVEY_STATUSES.map(
	(status) => `'${status}'`,
).join(", ");

/** {@link SurveyStore} over D1 (migrations/0037_surveys.sql). */
export class D1SurveyStore implements SurveyStore {
	readonly #db: D1Database;
	readonly #now: () => number;
	readonly #newLease: () => string;

	/**
	 * @param now Unix epoch milliseconds; defaults to `Date.now`.
	 * @param newLease Returns a token no other lease has; defaults to `crypto.randomUUID`.
	 */
	constructor(
		db: D1Database,
		now: () => number = Date.now,
		newLease: () => string = () => crypto.randomUUID(),
	) {
		this.#db = db;
		this.#now = now;
		this.#newLease = newLease;
	}

	async create(input: NewSurvey): Promise<Survey> {
		checkNewSurvey(input);
		const targets = uniqueTargets(input.targets);
		const recipients = uniqueRecipients(input.recipients);
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`INSERT INTO surveys (platform, requester_id, thread_id, channel_id, question, answer_type, options, visibility,
					deadline_at, remind_at, locale, time_zone, status, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
				RETURNING ${SURVEY_COLUMNS}`,
			)
			.bind(
				input.requester.platform,
				input.requester.userId,
				input.threadId,
				input.channelId,
				input.question.trim(),
				input.answerType,
				JSON.stringify(input.options.map((option) => option.trim())),
				input.visibility,
				input.deadlineAt,
				input.remindAt,
				input.locale,
				input.timeZone,
				now,
				now,
			)
			.first<SurveyRow>();
		if (row === null) {
			throw new Error("creating the survey returned no row");
		}
		// D1 gives no id inside a batch to the statements after an INSERT, so the rows that need it follow in a second
		// batch, and the question is removed again if they fail.
		const statements: D1PreparedStatement[] = [
			this.#db
				.prepare(
					`INSERT INTO survey_targets (survey_id, user_id, via_kind, via_id)
					SELECT ?, json_extract(value, '$.userId'), json_extract(value, '$.kind'), json_extract(value, '$.id')
					FROM json_each(?)`,
				)
				.bind(
					row.id,
					JSON.stringify(
						targets.map((target) => ({
							userId: target.userId,
							kind: target.via?.kind ?? null,
							id: target.via?.id ?? null,
						})),
					),
				),
		];
		const asked = new Set(targets.map((target) => target.userId));
		const excluded = [...new Set(input.excluded ?? [])].filter(
			(userId) => userId !== "" && !asked.has(userId),
		);
		if (excluded.length > 0) {
			statements.push(
				this.#db
					.prepare(
						`INSERT INTO survey_targets (survey_id, user_id, removed_at)
						SELECT ?, value, ? FROM json_each(?)`,
					)
					.bind(row.id, now, JSON.stringify(excluded)),
			);
		}
		if (recipients.length > 0) {
			statements.push(
				this.#db
					.prepare(
						`INSERT INTO survey_recipients (survey_id, kind, recipient_id)
						SELECT ?, json_extract(value, '$.kind'), json_extract(value, '$.id') FROM json_each(?)`,
					)
					.bind(row.id, JSON.stringify(recipients)),
			);
		}
		try {
			await this.#db.batch(statements);
		} catch (error) {
			await this.#db
				.prepare("DELETE FROM surveys WHERE id = ?")
				.bind(row.id)
				.run();
			throw error;
		}
		return surveyOf(row);
	}

	async find(id: number): Promise<Survey | null> {
		const row = await this.#db
			.prepare(`SELECT ${SURVEY_COLUMNS} FROM surveys WHERE id = ?`)
			.bind(id)
			.first<SurveyRow>();
		return row === null ? null : surveyOf(row);
	}

	async pendingInThread(threadId: string): Promise<Survey | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${SURVEY_COLUMNS} FROM surveys
				WHERE thread_id = ? AND status = 'pending'
				ORDER BY id DESC
				LIMIT 1`,
			)
			.bind(threadId)
			.first<SurveyRow>();
		return row === null ? null : surveyOf(row);
	}

	async inThread(input: {
		threadId: string;
		limit: number;
	}): Promise<Survey[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${SURVEY_COLUMNS} FROM surveys
				WHERE thread_id = ? AND status <> 'superseded'
				ORDER BY id DESC
				LIMIT ?`,
			)
			.bind(input.threadId, input.limit)
			.all<SurveyRow>();
		return results.map(surveyOf);
	}

	async setConfirmationMessage(input: {
		id: number;
		messageId: string;
	}): Promise<Survey | null> {
		const row = await this.#db
			.prepare(
				`UPDATE surveys SET confirmation_message_id = ?, updated_at = ?
				WHERE id = ? AND status = 'pending'
				RETURNING ${SURVEY_COLUMNS}`,
			)
			.bind(input.messageId, this.#now(), input.id)
			.first<SurveyRow>();
		return row === null ? null : surveyOf(row);
	}

	async advance(input: {
		id: number;
		from: SurveyStatus;
		to: SurveyStatus;
		lease?: string;
		holdMs?: number;
		questionPost?: SurveyPost;
		mentions?: readonly SurveyRecipient[];
		deadlineBy?: number;
	}): Promise<Survey | null> {
		if (input.holdMs !== undefined && !isHeldSurveyStatus(input.to)) {
			throw new Error(`no lease is held on a survey at ${input.to}`);
		}
		const now = this.#now();
		const set: string[] = ["status = ?", "updated_at = ?"];
		const values: (string | number | null)[] = [input.to, now];
		if (input.questionPost !== undefined) {
			set.push("question_message_id = ?", "question_thread_id = ?");
			values.push(input.questionPost.messageId, input.questionPost.threadId);
		}
		if (input.mentions !== undefined) {
			set.push("question_mentions = ?");
			values.push(
				JSON.stringify(
					input.mentions.map((mention) => ({
						kind: mention.kind,
						id: mention.id,
					})),
				),
			);
		}
		if (input.to === "open") {
			set.push("sent_at = coalesce(sent_at, ?)");
			values.push(now);
		}
		if (input.to === "closed" || input.to === "cancelled") {
			set.push("ended_at = ?");
			values.push(now);
		}
		if (input.holdMs !== undefined) {
			set.push("lease_token = ?", "lease_until = ?");
			values.push(this.#newLease(), now + input.holdMs);
		} else if (input.lease === undefined || !isHeldSurveyStatus(input.to)) {
			// A question at a status no one works on cannot be held (a CHECK of surveys).
			set.push("lease_token = NULL", "lease_until = NULL");
		}
		const held =
			input.lease === undefined
				? "(lease_token IS NULL OR lease_until <= ?)"
				: "lease_token = ? AND lease_until > ?";
		const heldValues = input.lease === undefined ? [now] : [input.lease, now];
		const due = input.deadlineBy === undefined ? "" : "AND deadline_at <= ?";
		const dueValues = input.deadlineBy === undefined ? [] : [input.deadlineBy];
		const row = await this.#db
			.prepare(
				`UPDATE surveys SET ${set.join(", ")}
				WHERE id = ? AND status = ? AND ${held} ${due}
				RETURNING ${SURVEY_COLUMNS}`,
			)
			.bind(...values, input.id, input.from, ...heldValues, ...dueValues)
			.first<SurveyRow>();
		return row === null ? null : surveyOf(row);
	}

	async claim(input: { id: number; leaseMs: number }): Promise<Survey | null> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE surveys SET lease_token = ?, lease_until = ?
				WHERE id = ? AND status IN (${HELD_STATUSES_SQL}) AND (lease_token IS NULL OR lease_until <= ?)
				RETURNING ${SURVEY_COLUMNS}`,
			)
			.bind(this.#newLease(), now + input.leaseMs, input.id, now)
			.first<SurveyRow>();
		return row === null ? null : surveyOf(row);
	}

	async release(input: { id: number; lease: string }): Promise<Survey | null> {
		const row = await this.#db
			.prepare(
				`UPDATE surveys SET lease_token = NULL, lease_until = NULL
				WHERE id = ? AND lease_token = ?
				RETURNING ${SURVEY_COLUMNS}`,
			)
			.bind(input.id, input.lease)
			.first<SurveyRow>();
		return row === null ? null : surveyOf(row);
	}

	async stalled(input: {
		now: number;
		limit: number;
		statuses?: readonly HeldSurveyStatus[];
	}): Promise<Survey[]> {
		const statuses = input.statuses ?? HELD_SURVEY_STATUSES;
		if (statuses.length === 0) {
			return [];
		}
		// The partial index surveys_in_progress is used only when the query repeats its condition.
		const { results } = await this.#db
			.prepare(
				`SELECT ${SURVEY_COLUMNS} FROM surveys
				WHERE status IN (${HELD_STATUSES_SQL}) AND status IN (${statuses.map(() => "?").join(", ")})
					AND (lease_token IS NULL OR lease_until <= ?)
				ORDER BY updated_at, id
				LIMIT ?`,
			)
			.bind(...statuses, input.now, input.limit)
			.all<SurveyRow>();
		return results.map(surveyOf);
	}

	async pastDeadline(input: { now: number; limit: number }): Promise<Survey[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${SURVEY_COLUMNS} FROM surveys
				WHERE status = 'open' AND deadline_at <= ?
				ORDER BY deadline_at, id
				LIMIT ?`,
			)
			.bind(input.now, input.limit)
			.all<SurveyRow>();
		return results.map(surveyOf);
	}

	async remindersDue(input: { now: number; limit: number }): Promise<Survey[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${SURVEY_COLUMNS} FROM surveys
				WHERE status = 'open' AND reminded_at IS NULL AND remind_at <= ? AND deadline_at > ?
				ORDER BY remind_at, id
				LIMIT ?`,
			)
			.bind(input.now, input.now, input.limit)
			.all<SurveyRow>();
		return results.map(surveyOf);
	}

	async markReminded(id: number): Promise<boolean> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE surveys SET reminded_at = ?, updated_at = ?
				WHERE id = ? AND status = 'open' AND remind_at IS NOT NULL AND reminded_at IS NULL
				RETURNING id`,
			)
			.bind(now, now, id)
			.first<{ id: number }>();
		return row !== null;
	}

	async markPosting(input: {
		id: number;
		lease: string;
		post: "question" | "results";
	}): Promise<boolean> {
		const [column, status] =
			input.post === "question"
				? ["question_posting_at", "sending"]
				: ["results_posting_at", "closing"];
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE surveys SET ${column} = ?
				WHERE id = ? AND status = ? AND lease_token = ? AND lease_until > ? AND ${column} IS NULL
				RETURNING id`,
			)
			.bind(now, input.id, status, input.lease, now)
			.first<{ id: number }>();
		return row !== null;
	}

	async allAnswered(input: { now: number; limit: number }): Promise<Survey[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${SURVEY_COLUMNS} FROM surveys s
				WHERE s.status = 'open' AND (s.lease_token IS NULL OR s.lease_until <= ?)
					AND json_array_length(s.awaiting_additions) = 0
					AND EXISTS (SELECT 1 FROM survey_targets t WHERE t.survey_id = s.id AND t.removed_at IS NULL)
					AND NOT EXISTS (
						SELECT 1 FROM survey_targets t
						WHERE t.survey_id = s.id AND t.removed_at IS NULL
							AND NOT EXISTS (
								SELECT 1 FROM survey_answers a WHERE a.survey_id = t.survey_id AND a.user_id = t.user_id
							)
					)
				ORDER BY s.id
				LIMIT ?`,
			)
			.bind(input.now, input.limit)
			.all<SurveyRow>();
		return results.map(surveyOf);
	}

	async awaitingAdditions(id: number): Promise<string[]> {
		const row = await this.#db
			.prepare("SELECT awaiting_additions FROM surveys WHERE id = ?")
			.bind(id)
			.first<{ awaiting_additions: string }>();
		if (row === null) {
			return [];
		}
		return JSON.parse(row.awaiting_additions) as string[];
	}

	async stopAwaiting(input: {
		id: number;
		userIds: readonly string[];
	}): Promise<void> {
		if (input.userIds.length === 0) {
			return;
		}
		await this.#db
			.prepare(
				`UPDATE surveys SET awaiting_additions = ${AWAITING_AFTER}
				WHERE id = ?`,
			)
			.bind(JSON.stringify(input.userIds), "[]", input.id)
			.run();
	}

	async questionMentions(id: number): Promise<SurveyRecipient[] | null> {
		const row = await this.#db
			.prepare("SELECT question_mentions FROM surveys WHERE id = ?")
			.bind(id)
			.first<{ question_mentions: string | null }>();
		if (row === null || row.question_mentions === null) {
			return null;
		}
		return JSON.parse(row.question_mentions) as SurveyRecipient[];
	}

	async forgetAnswers(id: number): Promise<void> {
		await this.#db
			.prepare(
				`DELETE FROM survey_answers
				WHERE survey_id = ?1
					AND EXISTS (SELECT 1 FROM surveys WHERE id = ?1 AND status = 'closed' AND visibility = 'aggregate')`,
			)
			.bind(id)
			.run();
	}

	async revise(input: {
		id: number;
		revision: SurveyRevision;
		awaiting?: readonly string[];
	}): Promise<Survey | null> {
		const current = await this.find(input.id);
		if (current === null) {
			return null;
		}
		const revision = input.revision;
		checkRevision(current, revision);
		const now = this.#now();
		const set: string[] = ["updated_at = ?"];
		const values: (string | number | null)[] = [now];
		if (revision.question !== undefined) {
			set.push("question = ?");
			values.push(revision.question.trim());
		}
		if (revision.answerType !== undefined || revision.options !== undefined) {
			const answerType = revision.answerType ?? current.answerType;
			set.push("answer_type = ?", "options = ?");
			values.push(
				answerType,
				JSON.stringify(
					optionsAfter(current, revision).map((option) => option.trim()),
				),
			);
		}
		if (revision.visibility !== undefined) {
			set.push("visibility = ?");
			values.push(revision.visibility);
		}
		if (revision.deadlineAt !== undefined) {
			set.push("deadline_at = ?");
			values.push(revision.deadlineAt);
		}
		if (revision.remindAt !== undefined) {
			set.push("remind_at = ?", "reminded_at = NULL");
			values.push(revision.remindAt);
		}
		const added = [...new Set(revision.addTargets ?? [])];
		const awaiting = [...new Set(input.awaiting ?? [])];
		if (added.length > 0 || awaiting.length > 0) {
			set.push(`awaiting_additions = ${AWAITING_AFTER}`);
			values.push(JSON.stringify(added), JSON.stringify(awaiting));
		}
		// An answer written after `current` was read would no longer fit a changed question, so the statement that
		// changes it checks again that there is none.
		const unanswered = changesWhatIsAsked(revision)
			? `AND NOT EXISTS (SELECT 1 FROM survey_answers a
				JOIN survey_targets t ON t.survey_id = a.survey_id AND t.user_id = a.user_id
				WHERE a.survey_id = s.id AND t.removed_at IS NULL)`
			: "";
		// Each statement of the batch checks again that the question is open and not held, so that a close begun after
		// it was read leaves whom it asks as they were; a batch is one transaction, so either all apply or none.
		const open = `EXISTS (SELECT 1 FROM surveys s WHERE s.id = ?1 AND s.status = 'open'
			AND (s.lease_token IS NULL OR s.lease_until <= ?2) ${unanswered})`;
		const statements: D1PreparedStatement[] = [
			this.#db
				.prepare(
					`UPDATE surveys AS s SET ${set.join(", ")}
					WHERE s.id = ? AND s.status = 'open' AND (s.lease_token IS NULL OR s.lease_until <= ?) ${unanswered}
					RETURNING ${SURVEY_COLUMNS}`,
				)
				.bind(...values, input.id, now),
		];
		if (added.length > 0) {
			statements.push(
				this.#db
					.prepare(
						`INSERT INTO survey_targets (survey_id, user_id)
						SELECT ?1, value FROM json_each(?3) WHERE ${open}
						ON CONFLICT (survey_id, user_id) DO UPDATE SET removed_at = NULL`,
					)
					.bind(input.id, now, JSON.stringify(added)),
			);
		}
		const removed = [...new Set(revision.removeTargets ?? [])];
		if (removed.length > 0) {
			statements.push(
				this.#db
					.prepare(
						`UPDATE survey_targets SET removed_at = ?2
						WHERE survey_id = ?1 AND removed_at IS NULL AND user_id IN (SELECT value FROM json_each(?3))
							AND ${open}`,
					)
					.bind(input.id, now, JSON.stringify(removed)),
			);
		}
		const [updated] = await this.#db.batch<SurveyRow>(statements);
		const row = updated?.results[0];
		return row === undefined ? null : surveyOf(row);
	}

	async markNotified(input: {
		id: number;
		userIds: readonly string[];
		at: number;
	}): Promise<string[]> {
		if (input.userIds.length === 0) {
			return [];
		}
		const { results } = await this.#db
			.prepare(
				`UPDATE survey_targets SET notified_at = ?
				WHERE survey_id = ? AND notified_at IS NULL AND user_id IN (SELECT value FROM json_each(?))
				RETURNING user_id`,
			)
			.bind(input.at, input.id, JSON.stringify(input.userIds))
			.all<{ user_id: string }>();
		return results.map((row) => row.user_id);
	}

	async unmarkNotified(input: {
		id: number;
		userIds: readonly string[];
		at: number;
	}): Promise<void> {
		if (input.userIds.length === 0) {
			return;
		}
		await this.#db
			.prepare(
				`UPDATE survey_targets SET notified_at = NULL
				WHERE survey_id = ? AND notified_at = ? AND user_id IN (SELECT value FROM json_each(?))`,
			)
			.bind(input.id, input.at, JSON.stringify(input.userIds))
			.run();
	}

	async recipients(id: number): Promise<SurveyRecipient[]> {
		const { results } = await this.#db
			.prepare(
				"SELECT kind, recipient_id FROM survey_recipients WHERE survey_id = ? ORDER BY rowid",
			)
			.bind(id)
			.all<{ kind: SurveyRecipientKind; recipient_id: string }>();
		return results.map((row) => ({ kind: row.kind, id: row.recipient_id }));
	}

	async targets(id: number): Promise<SurveyTarget[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${TARGET_COLUMNS} FROM survey_targets WHERE survey_id = ? ORDER BY rowid`,
			)
			.bind(id)
			.all<TargetRow>();
		return results.map(targetOf);
	}

	async answers(id: number): Promise<SurveyAnswer[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT a.survey_id, a.user_id, a.choices, a.text, a.answered_at
				FROM survey_answers a
				JOIN survey_targets t ON t.survey_id = a.survey_id AND t.user_id = a.user_id
				WHERE a.survey_id = ? AND t.removed_at IS NULL
				ORDER BY a.answered_at, a.user_id`,
			)
			.bind(id)
			.all<AnswerRow>();
		return results.map(answerOf);
	}

	async answer(input: {
		id: number;
		userId: string;
		answer: SurveyAnswerInput;
	}): Promise<SurveyAnswerOutcome> {
		const given = normalizedAnswer(input.answer);
		const now = this.#now();
		if (given !== null) {
			const choices =
				given.choices === null ? null : JSON.stringify(given.choices);
			// The WHERE clause is what keeps an INSERT … SELECT … ON CONFLICT from being read as a join (SQLite's upsert).
			const row = await this.#db
				.prepare(
					`INSERT INTO survey_answers (survey_id, user_id, choices, text, answered_at)
					SELECT s.id, t.user_id, ?3, ?4, ?5
					FROM surveys s JOIN survey_targets t ON t.survey_id = s.id
					WHERE s.id = ?1 AND t.user_id = ?2 AND t.removed_at IS NULL
						AND s.status = 'open' AND s.deadline_at > ?5
						AND CASE s.answer_type
							WHEN 'free_text' THEN ?3 IS NULL
							WHEN 'single' THEN ?3 IS NOT NULL AND json_array_length(?3) = 1
							ELSE ?3 IS NOT NULL
						END
						AND NOT EXISTS (
							SELECT 1 FROM json_each(coalesce(?3, '[]')) c
							WHERE c.value NOT IN (SELECT o.value FROM json_each(s.options) o)
						)
					ON CONFLICT (survey_id, user_id) DO UPDATE
						SET choices = excluded.choices, text = excluded.text, answered_at = excluded.answered_at
					RETURNING ${ANSWER_COLUMNS}`,
				)
				.bind(input.id, input.userId, choices, given.text, now)
				.first<AnswerRow>();
			if (row !== null) {
				return { kind: "recorded", answer: answerOf(row) };
			}
		}
		// Nothing was written; read why, to tell the person.
		const survey = await this.#db
			.prepare("SELECT status, deadline_at FROM surveys WHERE id = ?")
			.bind(input.id)
			.first<{ status: SurveyStatus; deadline_at: number }>();
		if (survey === null) {
			return { kind: "not_found" };
		}
		if (survey.status !== "open" || survey.deadline_at <= now) {
			return { kind: "not_open" };
		}
		const target = await this.#db
			.prepare(
				"SELECT 1 AS asked FROM survey_targets WHERE survey_id = ? AND user_id = ? AND removed_at IS NULL",
			)
			.bind(input.id, input.userId)
			.first<{ asked: number }>();
		if (target === null) {
			return { kind: "not_target" };
		}
		return { kind: "invalid" };
	}
}

/** Returns `answer` trimmed, as the columns hold it, or `null` when it is blank or names an option twice. */
function normalizedAnswer(
	answer: SurveyAnswerInput,
): { choices: string[] | null; text: string | null } | null {
	if ("text" in answer) {
		const text = answer.text.trim();
		return text === "" ? null : { choices: null, text };
	}
	const choices = answer.choices.map((choice) => choice.trim());
	if (choices.length === 0 || new Set(choices).size !== choices.length) {
		return null;
	}
	return { choices, text: null };
}

function checkNewSurvey(input: NewSurvey): void {
	if (input.requester.platform !== "slack") {
		throw new Error(
			`a survey is asked on Slack only, not on ${input.requester.platform}`,
		);
	}
	if (input.question.trim() === "") {
		throw new Error("the survey's question is blank");
	}
	checkOptions(input.answerType, input.options);
	checkReminder(input.remindAt, input.deadlineAt);
	if (input.targets.length === 0) {
		throw new Error("the survey asks no one");
	}
}

function checkRevision(survey: Survey, revision: SurveyRevision): void {
	if (revision.question !== undefined && revision.question.trim() === "") {
		throw new Error("the survey's question is blank");
	}
	if (revision.answerType !== undefined || revision.options !== undefined) {
		checkOptions(
			revision.answerType ?? survey.answerType,
			optionsAfter(survey, revision),
		);
	}
	checkReminder(
		revision.remindAt === undefined ? survey.remindAt : revision.remindAt,
		revision.deadlineAt ?? survey.deadlineAt,
	);
}

/**
 * Returns the options `survey` has after `revision`: those it gives, none when it turns the question to free text, or
 * the ones it has.
 */
function optionsAfter(survey: Survey, revision: SurveyRevision): string[] {
	if (revision.options !== undefined) {
		return revision.options;
	}
	return revision.answerType === "free_text" ? [] : survey.options;
}

/**
 * Whether `revision` changes what is asked, how it is answered or how the answers are shown: what those who answered
 * already did not answer to, so it may change only while no one did.
 */
export function changesWhatIsAsked(revision: SurveyRevision): boolean {
	return (
		revision.question !== undefined ||
		revision.answerType !== undefined ||
		revision.options !== undefined ||
		revision.visibility !== undefined
	);
}

function checkOptions(answerType: SurveyAnswerType, options: string[]): void {
	const trimmed = options.map((option) => option.trim());
	if (answerType === "free_text") {
		if (trimmed.length > 0) {
			throw new Error("a survey answered in free text has no options");
		}
		return;
	}
	if (trimmed.length < 2) {
		throw new Error("a survey answered with options needs two or more");
	}
	if (trimmed.some((option) => option === "")) {
		throw new Error("a survey's option is blank");
	}
	if (new Set(trimmed).size !== trimmed.length) {
		throw new Error("a survey's options repeat");
	}
}

function checkReminder(remindAt: number | null, deadlineAt: number): void {
	if (remindAt !== null && remindAt >= deadlineAt) {
		throw new Error("a survey's reminder is not before its deadline");
	}
}

/**
 * Returns `targets` with each userId once, in the input order, so that a person in several recipients is asked once.
 * The entry kept is the first one, which names the first recipient they were found in.
 */
function uniqueTargets(targets: NewSurveyTarget[]): NewSurveyTarget[] {
	const seen = new Map<string, NewSurveyTarget>();
	for (const target of targets) {
		if (!seen.has(target.userId)) {
			seen.set(target.userId, target);
		}
	}
	return [...seen.values()];
}

function uniqueRecipients(recipients: SurveyRecipient[]): SurveyRecipient[] {
	const seen = new Map<string, SurveyRecipient>();
	for (const recipient of recipients) {
		seen.set(`${recipient.kind}:${recipient.id}`, recipient);
	}
	return [...seen.values()];
}

function surveyOf(row: SurveyRow): Survey {
	const what = `the survey ${row.id}`;
	const platform = parsePlatform(row.platform);
	if (platform === null) {
		throw new Error(`${what} has an unknown platform: ${row.platform}`);
	}
	const locale = parseLocale(row.locale);
	if (locale === null) {
		throw new Error(`${what} has an unknown locale: ${row.locale}`);
	}
	return {
		id: row.id,
		requester: { platform, userId: row.requester_id },
		threadId: row.thread_id,
		confirmationMessageId: row.confirmation_message_id,
		channelId: row.channel_id,
		questionPost:
			row.question_message_id === null || row.question_thread_id === null
				? null
				: {
						messageId: row.question_message_id,
						threadId: row.question_thread_id,
					},
		question: row.question,
		answerType: row.answer_type,
		options: JSON.parse(row.options) as string[],
		visibility: row.visibility,
		deadlineAt: row.deadline_at,
		remindAt: row.remind_at,
		remindedAt: row.reminded_at,
		locale,
		timeZone: row.time_zone,
		status: row.status,
		lease:
			row.lease_token === null || row.lease_until === null
				? null
				: { token: row.lease_token, until: row.lease_until },
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		sentAt: row.sent_at,
		endedAt: row.ended_at,
	};
}

function targetOf(row: TargetRow): SurveyTarget {
	return {
		surveyId: row.survey_id,
		userId: row.user_id,
		via:
			row.via_kind === null || row.via_id === null
				? null
				: { kind: row.via_kind, id: row.via_id },
		notifiedAt: row.notified_at,
		removedAt: row.removed_at,
	};
}

function answerOf(row: AnswerRow): SurveyAnswer {
	return {
		surveyId: row.survey_id,
		userId: row.user_id,
		choices:
			row.choices === null ? null : (JSON.parse(row.choices) as string[]),
		text: row.text,
		answeredAt: row.answered_at,
	};
}
