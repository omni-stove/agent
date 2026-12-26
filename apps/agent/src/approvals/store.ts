import { parsePlatform } from "../chat/platforms";
import { parseLocale } from "../i18n/locale";
import { parseApprovalConditions, parseApprovalMaterials } from "./materials";
import {
	type Approval,
	type ApprovalDecision,
	type ApprovalStatus,
	MAX_APPROVAL_REMINDERS,
	type NewApproval,
} from "./types";

/**
 * The approvals, kept in D1 (migrations/0041_approvals.sql).
 *
 * Every change of status checks, in the same statement, the status it moves from, so that two presses at once move an
 * approval once. Deciding also checks the approver there.
 */
export interface ApprovalStore {
	/**
	 * Creates an approval at `pending`.
	 *
	 * @throws If `input` does not fit: a platform other than Slack, the requester as the approver, a blank subject or
	 *   details, terms or materials that do not parse (`parseApprovalConditions`, `parseApprovalMaterials`).
	 */
	create(input: NewApproval): Promise<Approval>;
	/** Returns the approval `id`, or `null`. */
	find(id: number): Promise<Approval | null>;
	/** Returns up to `limit` approvals asked in the Chat SDK thread `threadId`, the newest first. */
	inThread(input: { threadId: string; limit: number }): Promise<Approval[]>;
	/**
	 * Records the confirmation card of the pending approval `id`.
	 *
	 * @returns The approval as it now is, or `null` if it is not recorded or no longer `pending`.
	 */
	setConfirmationMessage(input: {
		id: number;
		messageId: string;
	}): Promise<Approval | null>;
	/**
	 * Moves the approval `id` from `pending` to `requested` (送る), with its first reminder at `nextNudgeAt`.
	 *
	 * @returns The approval as it now is, or `null` (nothing changed) if it is not `pending`.
	 */
	request(input: { id: number; nextNudgeAt: number }): Promise<Approval | null>;
	/**
	 * Records the approver's card of the approval `id`, once, whatever its status since 送る.
	 *
	 * @returns The approval as it now is, or `null` if it was not sent or its card is recorded already.
	 */
	setRequestMessage(input: {
		id: number;
		messageId: string;
	}): Promise<Approval | null>;
	/**
	 * Moves the approval `id` from `requested` to `failed`, as its card could not be posted; only while no card is
	 * recorded, so that one the approver can press is not failed.
	 *
	 * @returns The approval as it now is, or `null` if it is not such.
	 */
	fail(id: number): Promise<Approval | null>;
	/**
	 * Moves the approval `id` from `from` (`pending` or `requested`) to `withdrawn`.
	 *
	 * @returns The approval as it now is, or `null` if it is not at `from`.
	 */
	withdraw(input: {
		id: number;
		from: "pending" | "requested";
	}): Promise<Approval | null>;
	/**
	 * Decides the `requested` approval `id` as `approverId`, which has to be its approver. A rejection needs a reason.
	 *
	 * @returns The approval as it now is, or `null` (nothing changed) if it is not `requested`, `approverId` is not its
	 *   approver, or a rejection has no reason.
	 */
	decide(input: {
		id: number;
		approverId: string;
		decision: ApprovalDecision;
		reason: string | null;
	}): Promise<Approval | null>;
	/** Returns up to `limit` `requested` approvals whose next nudge is due at `now`, the earliest first. */
	nudgesDue(input: { now: number; limit: number }): Promise<Approval[]>;
	/**
	 * Takes the nudge of the `requested` approval `id` that was due at `dueAt`, before it is posted, so that it is
	 * posted once: a reminder while fewer than {@link MAX_APPROVAL_REMINDERS} were sent, the next then at `nextAt`;
	 * after that, the requester's notice, with no nudge after it.
	 *
	 * @returns The approval as it now is and which nudge to post, or `null` if another process took it, it is no longer
	 *   `requested`, or it is not due at `now`.
	 */
	takeNudge(input: {
		id: number;
		dueAt: number;
		nextAt: number;
		now: number;
	}): Promise<TakenNudge | null>;
	/**
	 * Returns up to `limit` `requested` approvals sent at or before `before` whose card is not recorded: a process
	 * stopped while it posted it.
	 */
	unposted(input: { before: number; limit: number }): Promise<Approval[]>;
	/**
	 * Searches the approved and rejected approvals as past cases: those whose subject, terms or reason contain every
	 * word of `query` (case-insensitive for Latin letters), and, with `decision`, that were decided so; the newest
	 * decision first. A blank `query` matches every one.
	 */
	search(input: {
		query: string;
		decision?: ApprovalDecision;
		limit: number;
	}): Promise<Approval[]>;
}

/** A nudge {@link ApprovalStore.takeNudge} took: the approval as it now is, and which nudge to post. */
export interface TakenNudge {
	approval: Approval;
	nudge: "reminder" | "escalation";
}

interface ApprovalRow {
	id: number;
	platform: string;
	requester_id: string;
	approver_id: string;
	subject: string;
	details: string;
	conditions: string;
	deadline_at: number | null;
	thread_id: string;
	confirmation_message_id: string | null;
	request_message_id: string | null;
	materials: string;
	locale: string;
	time_zone: string;
	status: ApprovalStatus;
	reason: string | null;
	decided_at: number | null;
	requested_at: number | null;
	reminders_sent: number;
	next_nudge_at: number | null;
	escalated_at: number | null;
	created_at: number;
	updated_at: number;
}

const COLUMNS =
	"id, platform, requester_id, approver_id, subject, details, conditions, deadline_at, thread_id, confirmation_message_id, request_message_id, materials, locale, time_zone, status, reason, decided_at, requested_at, reminders_sent, next_nudge_at, escalated_at, created_at, updated_at";

/**
 * Whether an approval `a` matches one search word, as an SQL condition of its three parameters, each the word: in its
 * subject, its reason, or a term's label and value.
 */
// instr rather than LIKE, so that a % or _ someone searches for is matched as written.
const WORD_MATCH = `(instr(lower(a.subject), ?) > 0 OR instr(lower(coalesce(a.reason, '')), ?) > 0
	OR EXISTS (SELECT 1 FROM json_each(a.conditions) c
		WHERE instr(lower(json_extract(c.value, '$.label') || ' ' || json_extract(c.value, '$.value')), ?) > 0))`;

/** {@link ApprovalStore} over D1 (migrations/0041_approvals.sql). */
export class D1ApprovalStore implements ApprovalStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async create(input: NewApproval): Promise<Approval> {
		if (input.requester.platform !== "slack") {
			throw new Error(
				`an approval is asked on Slack only, not on ${input.requester.platform}`,
			);
		}
		if (input.approver.platform !== input.requester.platform) {
			throw new Error("the approver is on another platform");
		}
		if (input.approver.userId === input.requester.userId) {
			throw new Error("the requester cannot approve their own request");
		}
		const subject = input.subject.trim();
		const details = input.details.trim();
		if (subject === "" || details === "") {
			throw new Error("the approval's subject or details are blank");
		}
		const conditions = parseApprovalConditions(input.conditions);
		if (conditions === null) {
			throw new Error("the approval's terms do not fit");
		}
		const materials = parseApprovalMaterials(input.materials);
		if (materials === null) {
			throw new Error("the approval's materials do not fit");
		}
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`INSERT INTO approvals (platform, requester_id, approver_id, subject, details, conditions, deadline_at,
					thread_id, materials, locale, time_zone, status, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.requester.platform,
				input.requester.userId,
				input.approver.userId,
				subject,
				details,
				JSON.stringify(conditions),
				input.deadlineAt,
				input.threadId,
				JSON.stringify(materials),
				input.locale,
				input.timeZone,
				now,
				now,
			)
			.first<ApprovalRow>();
		if (row === null) {
			throw new Error("creating the approval returned no row");
		}
		return approvalOf(row);
	}

	async find(id: number): Promise<Approval | null> {
		return this.#one(`SELECT ${COLUMNS} FROM approvals WHERE id = ?`, id);
	}

	async inThread(input: {
		threadId: string;
		limit: number;
	}): Promise<Approval[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM approvals WHERE thread_id = ? ORDER BY id DESC LIMIT ?`,
			)
			.bind(input.threadId, input.limit)
			.all<ApprovalRow>();
		return results.map(approvalOf);
	}

	async setConfirmationMessage(input: {
		id: number;
		messageId: string;
	}): Promise<Approval | null> {
		return this.#one(
			`UPDATE approvals SET confirmation_message_id = ?, updated_at = ?
			WHERE id = ? AND status = 'pending'
			RETURNING ${COLUMNS}`,
			input.messageId,
			this.#now(),
			input.id,
		);
	}

	async request(input: {
		id: number;
		nextNudgeAt: number;
	}): Promise<Approval | null> {
		const now = this.#now();
		return this.#one(
			`UPDATE approvals SET status = 'requested', requested_at = ?, next_nudge_at = ?, updated_at = ?
			WHERE id = ? AND status = 'pending'
			RETURNING ${COLUMNS}`,
			now,
			input.nextNudgeAt,
			now,
			input.id,
		);
	}

	async setRequestMessage(input: {
		id: number;
		messageId: string;
	}): Promise<Approval | null> {
		return this.#one(
			`UPDATE approvals SET request_message_id = ?, updated_at = ?
			WHERE id = ? AND requested_at IS NOT NULL AND request_message_id IS NULL
			RETURNING ${COLUMNS}`,
			input.messageId,
			this.#now(),
			input.id,
		);
	}

	async fail(id: number): Promise<Approval | null> {
		return this.#one(
			`UPDATE approvals SET status = 'failed', next_nudge_at = NULL, updated_at = ?
			WHERE id = ? AND status = 'requested' AND request_message_id IS NULL
			RETURNING ${COLUMNS}`,
			this.#now(),
			id,
		);
	}

	async withdraw(input: {
		id: number;
		from: "pending" | "requested";
	}): Promise<Approval | null> {
		return this.#one(
			`UPDATE approvals SET status = 'withdrawn', next_nudge_at = NULL, updated_at = ?
			WHERE id = ? AND status = ?
			RETURNING ${COLUMNS}`,
			this.#now(),
			input.id,
			input.from,
		);
	}

	async decide(input: {
		id: number;
		approverId: string;
		decision: ApprovalDecision;
		reason: string | null;
	}): Promise<Approval | null> {
		const reason = input.reason?.trim() || null;
		if (input.decision === "rejected" && reason === null) {
			return null;
		}
		const now = this.#now();
		return this.#one(
			`UPDATE approvals SET status = ?, reason = ?, decided_by = approver_id, decided_at = ?, next_nudge_at = NULL,
				updated_at = ?
			WHERE id = ? AND status = 'requested' AND approver_id = ?
			RETURNING ${COLUMNS}`,
			input.decision,
			reason,
			now,
			now,
			input.id,
			input.approverId,
		);
	}

	async nudgesDue(input: { now: number; limit: number }): Promise<Approval[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM approvals
				WHERE status = 'requested' AND next_nudge_at <= ?
				ORDER BY next_nudge_at, id
				LIMIT ?`,
			)
			.bind(input.now, input.limit)
			.all<ApprovalRow>();
		return results.map(approvalOf);
	}

	async takeNudge(input: {
		id: number;
		dueAt: number;
		nextAt: number;
		now: number;
	}): Promise<TakenNudge | null> {
		// The right-hand sides all read the row as it was before the update, so each CASE sees the same count.
		const approval = await this.#one(
			`UPDATE approvals SET
				reminders_sent = CASE WHEN reminders_sent < ${MAX_APPROVAL_REMINDERS} THEN reminders_sent + 1 ELSE reminders_sent END,
				escalated_at = CASE WHEN reminders_sent < ${MAX_APPROVAL_REMINDERS} THEN escalated_at ELSE ?1 END,
				next_nudge_at = CASE WHEN reminders_sent < ${MAX_APPROVAL_REMINDERS} THEN ?2 ELSE NULL END,
				updated_at = ?1
			WHERE id = ?3 AND status = 'requested' AND next_nudge_at = ?4 AND next_nudge_at <= ?1
			RETURNING ${COLUMNS}`,
			input.now,
			input.nextAt,
			input.id,
			input.dueAt,
		);
		if (approval === null) {
			return null;
		}
		return {
			approval,
			nudge: approval.escalatedAt === null ? "reminder" : "escalation",
		};
	}

	async unposted(input: {
		before: number;
		limit: number;
	}): Promise<Approval[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM approvals
				WHERE status = 'requested' AND request_message_id IS NULL AND requested_at <= ?
				ORDER BY requested_at, id
				LIMIT ?`,
			)
			.bind(input.before, input.limit)
			.all<ApprovalRow>();
		return results.map(approvalOf);
	}

	async search(input: {
		query: string;
		decision?: ApprovalDecision;
		limit: number;
	}): Promise<Approval[]> {
		// SQLite's lower() folds ASCII letters alone, so the words are folded no further.
		const folded = input.query.replace(/[A-Z]/g, (letter) =>
			letter.toLowerCase(),
		);
		const words = [
			...new Set(folded.split(/\s+/).filter((word) => word !== "")),
			// D1 binds at most 100 parameters to a statement; each word takes 3, and the limit and decision 2 more.
		].slice(0, 32);
		const matches = words.map(() => WORD_MATCH);
		const decided =
			input.decision === undefined
				? "a.status IN ('approved', 'rejected')"
				: "a.status IN ('approved', 'rejected') AND a.status = ?";
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM approvals a
				WHERE ${[decided, ...matches].join(" AND ")}
				ORDER BY a.decided_at DESC, a.id DESC
				LIMIT ?`,
			)
			.bind(
				...(input.decision === undefined ? [] : [input.decision]),
				...words.flatMap((word) => [word, word, word]),
				input.limit,
			)
			.all<ApprovalRow>();
		return results.map(approvalOf);
	}

	async #one(
		query: string,
		...values: (string | number | null)[]
	): Promise<Approval | null> {
		const statement = this.#db.prepare(query).bind(...values);
		const row = await statement.first<ApprovalRow>();
		return row === null ? null : approvalOf(row);
	}
}

function approvalOf(row: ApprovalRow): Approval {
	const what = `the approval ${row.id}`;
	const platform = parsePlatform(row.platform);
	if (platform === null) {
		throw new Error(`${what} has an unknown platform: ${row.platform}`);
	}
	const locale = parseLocale(row.locale);
	if (locale === null) {
		throw new Error(`${what} has an unknown locale: ${row.locale}`);
	}
	const conditions = parseApprovalConditions(JSON.parse(row.conditions));
	const materials = parseApprovalMaterials(JSON.parse(row.materials));
	if (conditions === null || materials === null) {
		throw new Error(`${what} has terms or materials that do not parse`);
	}
	return {
		id: row.id,
		requester: { platform, userId: row.requester_id },
		approver: { platform, userId: row.approver_id },
		subject: row.subject,
		details: row.details,
		conditions,
		deadlineAt: row.deadline_at,
		threadId: row.thread_id,
		confirmationMessageId: row.confirmation_message_id,
		requestMessageId: row.request_message_id,
		materials,
		locale,
		timeZone: row.time_zone,
		status: row.status,
		reason: row.reason,
		decidedAt: row.decided_at,
		requestedAt: row.requested_at,
		remindersSent: row.reminders_sent,
		nextNudgeAt: row.next_nudge_at,
		escalatedAt: row.escalated_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}
