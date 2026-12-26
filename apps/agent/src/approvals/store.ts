import { parsePlatform } from "../chat/platforms";
import { parseLocale } from "../i18n/locale";
import { parseApprovalConditions, parseApprovalMaterials } from "./materials";
import {
	type Approval,
	type ApprovalDecision,
	type ApprovalMaterials,
	type ApprovalRevision,
	type ApprovalStatus,
	MAX_APPROVAL_REMINDERS,
	type NewApproval,
	type NewApprovalRequest,
} from "./types";

/**
 * The approvals, kept in D1 (migrations/0041_approvals.sql, 0042_approval_gathering.sql).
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
	/**
	 * Creates an approval at `gathering`, with no materials yet.
	 *
	 * @throws If `input` does not fit, as {@link create} does.
	 */
	open(input: NewApprovalRequest): Promise<Approval>;
	/**
	 * Changes the approval `id` before 送る, while it is `gathering` or `pending` and still at `revision`, counting one
	 * more revision and freeing it for the next gathering to take up. With `regather`, its materials are dropped and it
	 * moves to `gathering`, to be gathered again; its confirmation card stays recorded until a new one is.
	 *
	 * @returns The approval as it now is, or `null` (nothing changed) if it was sent, ended, or changed meanwhile.
	 * @throws If a change does not fit: the requester as the approver, a blank subject or details, terms that do not parse.
	 */
	revise(input: {
		id: number;
		revision: number;
		changes: ApprovalRevision;
		regather: boolean;
	}): Promise<Approval | null>;
	/**
	 * Takes up gathering the materials of the approval `id` until `leaseUntil`, counting one more attempt: only while it
	 * is `gathering` and no other process holds it at `now`.
	 *
	 * @returns The approval as it now is, or `null` if another process holds it or it is not `gathering`.
	 */
	claimGathering(input: {
		id: number;
		now: number;
		leaseUntil: number;
	}): Promise<Approval | null>;
	/**
	 * Records the materials gathered for the approval `id` at `revision`, while it is still `gathering` at it.
	 *
	 * @returns The approval as it now is, or `null` if it was changed or ended meanwhile.
	 * @throws If `materials` do not parse (`parseApprovalMaterials`).
	 */
	setMaterials(input: {
		id: number;
		revision: number;
		materials: ApprovalMaterials;
	}): Promise<Approval | null>;
	/**
	 * Moves the approval `id` from `gathering` to `pending` with its confirmation card `messageId`, while it is still at
	 * `revision` and its materials are recorded.
	 *
	 * @returns The approval as it now is, or `null` if it was changed or ended meanwhile.
	 */
	ready(input: {
		id: number;
		revision: number;
		messageId: string;
	}): Promise<Approval | null>;
	/**
	 * Returns up to `limit` `gathering` approvals no process holds: whose lease ran out at `now`, or that no process took
	 * since `before`. The oldest first.
	 */
	gatheringDue(input: {
		now: number;
		before: number;
		limit: number;
	}): Promise<Approval[]>;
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
	 * Moves the approval `id` from `from` (`gathering`, `pending` or `requested`) to `withdrawn`.
	 *
	 * @returns The approval as it now is, or `null` if it is not at `from`.
	 */
	withdraw(input: {
		id: number;
		from: "gathering" | "pending" | "requested";
		/** When given, withdraws only if the approval is still at this revision. */
		revision?: number;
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
	materials: string | null;
	locale: string;
	time_zone: string;
	status: ApprovalStatus;
	reason: string | null;
	decided_at: number | null;
	requested_at: number | null;
	reminders_sent: number;
	next_nudge_at: number | null;
	escalated_at: number | null;
	revision: number;
	gather_attempts: number;
	gather_lease_until: number | null;
	created_at: number;
	updated_at: number;
}

const COLUMNS =
	"id, platform, requester_id, approver_id, subject, details, conditions, deadline_at, thread_id, confirmation_message_id, request_message_id, materials, locale, time_zone, status, reason, decided_at, requested_at, reminders_sent, next_nudge_at, escalated_at, revision, gather_attempts, gather_lease_until, created_at, updated_at";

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
		const materials = parseApprovalMaterials(input.materials);
		if (materials === null) {
			throw new Error("the approval's materials do not fit");
		}
		return this.#insert(input, materials);
	}

	async open(input: NewApprovalRequest): Promise<Approval> {
		return this.#insert(input, null);
	}

	async #insert(
		input: NewApprovalRequest,
		materials: ApprovalMaterials | null,
	): Promise<Approval> {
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
		const subject = requiredText(input.subject, "subject");
		const details = requiredText(input.details, "details");
		const conditions = parseApprovalConditions(input.conditions);
		if (conditions === null) {
			throw new Error("the approval's terms do not fit");
		}
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`INSERT INTO approvals (platform, requester_id, approver_id, subject, details, conditions, deadline_at,
					thread_id, materials, locale, time_zone, status, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
				materials === null ? null : JSON.stringify(materials),
				input.locale,
				input.timeZone,
				materials === null ? "gathering" : "pending",
				now,
				now,
			)
			.first<ApprovalRow>();
		if (row === null) {
			throw new Error("creating the approval returned no row");
		}
		return approvalOf(row);
	}

	async revise(input: {
		id: number;
		revision: number;
		changes: ApprovalRevision;
		regather: boolean;
	}): Promise<Approval | null> {
		const { changes } = input;
		const sets: string[] = [];
		const values: (string | number | null)[] = [];
		if (changes.approver !== undefined) {
			if (changes.approver.platform !== "slack") {
				throw new Error("the approver is on another platform");
			}
			sets.push("approver_id = ?");
			values.push(changes.approver.userId);
		}
		if (changes.subject !== undefined) {
			sets.push("subject = ?");
			values.push(requiredText(changes.subject, "subject"));
		}
		if (changes.details !== undefined) {
			sets.push("details = ?");
			values.push(requiredText(changes.details, "details"));
		}
		if (changes.conditions !== undefined) {
			const conditions = parseApprovalConditions(changes.conditions);
			if (conditions === null) {
				throw new Error("the approval's terms do not fit");
			}
			sets.push("conditions = ?");
			values.push(JSON.stringify(conditions));
		}
		if (changes.deadlineAt !== undefined) {
			sets.push("deadline_at = ?");
			values.push(changes.deadlineAt);
		}
		if (input.regather) {
			sets.push(
				"status = 'gathering'",
				"materials = NULL",
			);
		}
		// A process gathering the revision before can no longer record it, so the next one need not wait out its lease.
		// Its attempt never stopped on its own, so it must not count against the next gathering's limit.
		sets.push(
			"gather_attempts = 0",
			"gather_lease_until = NULL",
			"revision = revision + 1",
			"updated_at = ?",
		);
		values.push(this.#now());
		return this.#one(
			`UPDATE approvals SET ${sets.join(", ")}
			WHERE id = ? AND revision = ? AND status IN ('gathering', 'pending')
			RETURNING ${COLUMNS}`,
			...values,
			input.id,
			input.revision,
		);
	}

	async claimGathering(input: {
		id: number;
		now: number;
		leaseUntil: number;
	}): Promise<Approval | null> {
		return this.#one(
			`UPDATE approvals SET gather_attempts = gather_attempts + 1, gather_lease_until = ?, updated_at = ?
			WHERE id = ? AND status = 'gathering' AND (gather_lease_until IS NULL OR gather_lease_until <= ?)
			RETURNING ${COLUMNS}`,
			input.leaseUntil,
			input.now,
			input.id,
			input.now,
		);
	}

	async setMaterials(input: {
		id: number;
		revision: number;
		materials: ApprovalMaterials;
	}): Promise<Approval | null> {
		const materials = parseApprovalMaterials(input.materials);
		if (materials === null) {
			throw new Error("the approval's materials do not fit");
		}
		return this.#one(
			`UPDATE approvals SET materials = ?, updated_at = ?
			WHERE id = ? AND status = 'gathering' AND revision = ?
			RETURNING ${COLUMNS}`,
			JSON.stringify(materials),
			this.#now(),
			input.id,
			input.revision,
		);
	}

	async ready(input: {
		id: number;
		revision: number;
		messageId: string;
	}): Promise<Approval | null> {
		return this.#one(
			`UPDATE approvals SET status = 'pending', confirmation_message_id = ?, gather_lease_until = NULL, updated_at = ?
			WHERE id = ? AND status = 'gathering' AND revision = ? AND materials IS NOT NULL
			RETURNING ${COLUMNS}`,
			input.messageId,
			this.#now(),
			input.id,
			input.revision,
		);
	}

	async gatheringDue(input: {
		now: number;
		before: number;
		limit: number;
	}): Promise<Approval[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM approvals
				WHERE status = 'gathering'
					AND ((gather_lease_until IS NULL AND updated_at <= ?) OR gather_lease_until <= ?)
				ORDER BY id
				LIMIT ?`,
			)
			.bind(input.before, input.now, input.limit)
			.all<ApprovalRow>();
		return results.map(approvalOf);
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
		from: "gathering" | "pending" | "requested";
		revision?: number;
	}): Promise<Approval | null> {
		return this.#one(
			`UPDATE approvals SET status = 'withdrawn', next_nudge_at = NULL, gather_lease_until = NULL, updated_at = ?
			WHERE id = ? AND status = ? AND (? IS NULL OR revision = ?)
			RETURNING ${COLUMNS}`,
			this.#now(),
			input.id,
			input.from,
			input.revision ?? null,
			input.revision ?? null,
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
	const materials =
		row.materials === null
			? null
			: parseApprovalMaterials(JSON.parse(row.materials));
	if (conditions === null || (row.materials !== null && materials === null)) {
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
		revision: row.revision,
		gatherAttempts: row.gather_attempts,
		gatherLeaseUntil: row.gather_lease_until,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function requiredText(value: string, field: string): string {
	const trimmed = value.trim();
	if (trimmed === "") {
		throw new Error(`the approval's ${field} is blank`);
	}
	return trimmed;
}
