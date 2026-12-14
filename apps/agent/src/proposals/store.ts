import type { ChatChannel } from "../channels/resolver";
import { parsePlatform } from "../chat/platforms";
import type { Env, RepoName } from "../types";

/**
 * Where a proposal stands (migrations/0017_proposals.sql): `proposed` until someone answers it, then `adopted`
 * (handed to the planner), `rejecting` (rejected, waiting for the reason in the thread) and later `rejected`, or
 * `expired` (no answer, or no reason after 「不採用」, in {@link PROPOSAL_EXPIRY_MS}; closed as undecided).
 */
export type ProposalStatus =
	| "proposed"
	| "adopted"
	| "rejecting"
	| "rejected"
	| "expired";

/** How long a proposal may stay unanswered before it expires: 7 days. */
export const PROPOSAL_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A repo with this many unanswered proposals is not sent the proposer again, and the proposals that would take it
 * past this are not posted.
 */
export const MAX_UNANSWERED_PROPOSALS = 3;

/**
 * The statuses of a proposal still waiting on a person: `proposed`, or `rejecting` (rejected, the reason not yet
 * given). Both count as unanswered and expire, so that a proposal no one gives the reason for does not stay open.
 */
const UNANSWERED = "status IN ('proposed', 'rejecting')";

/** One proposal: its parent issue, and the card it was posted with. */
export interface ProposalRecord {
	repo: RepoName;
	issueNumber: number;
	/** The channel the card was posted to. */
	channel: ChatChannel;
	/** The Chat SDK thread ID of the card's thread, which is linked to the issue. */
	threadId: string;
	status: ProposalStatus;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** When it left `proposed`, in Unix epoch milliseconds; `null` while proposed. */
	decidedAt: number | null;
	/** The GitHub login of who adopted or rejected it; `null` while proposed and once expired. */
	decidedBy: string | null;
}

/** The answers a person gives a proposal with its card's buttons. */
export type ProposalAnswer = "adopted" | "rejecting";

/** The statuses a proposal can be rejected from with its reason: unanswered, or rejected and waiting for the reason. */
export type RejectableStatus = "proposed" | "rejecting";

/** The proposals posted to the channels, kept in D1's `proposals`. Get the Worker's with {@link proposalStoreFor}. */
export interface ProposalStore {
	/**
	 * Records a proposal just posted, as `proposed` from now.
	 *
	 * @throws If `repo`#`issueNumber` is already recorded (in any spelling of `repo`).
	 */
	record(input: {
		repo: RepoName;
		issueNumber: number;
		channel: ChatChannel;
		threadId: string;
	}): Promise<ProposalRecord>;
	/** Returns the proposal of `repo`#`issueNumber` (`repo` matched case-insensitively), or `null`. */
	find(repo: string, issueNumber: number): Promise<ProposalRecord | null>;
	/**
	 * Returns the proposal whose card's thread is `threadId`, or `null` when the thread is no proposal's, so that a
	 * reply in the card's thread can be read as about that proposal.
	 */
	findByThread(threadId: string): Promise<ProposalRecord | null>;
	/** Returns how many of `repo`'s proposals (matched case-insensitively) are still `proposed` or `rejecting`. */
	unansweredCount(repo: string): Promise<number>;
	/** Returns up to `limit` of `repo`'s proposals (matched case-insensitively), newest first, in any status. */
	listForRepo(repo: string, limit: number): Promise<ProposalRecord[]>;
	/**
	 * Moves a proposal that is still at `from` to `rejected`, once the reason is recorded. One coming from
	 * `rejecting` keeps who pressed 「不採用」 and when; one coming from `proposed` is decided by `decidedBy` now.
	 *
	 * @returns The proposal as it now is, or `null` (nothing changed) if it is not recorded or no longer at `from`,
	 *   e.g. someone else answered it first.
	 */
	reject(input: {
		repo: string;
		issueNumber: number;
		from: RejectableStatus;
		decidedBy: string;
	}): Promise<ProposalRecord | null>;
	/**
	 * Takes back a {@link reject} whose effect on GitHub failed: moves a `rejected` proposal back to `to`, the
	 * status {@link reject} moved it from (dropping who decided it and when, for `proposed`).
	 */
	unreject(input: {
		repo: string;
		issueNumber: number;
		to: RejectableStatus;
	}): Promise<void>;
	/**
	 * Moves a `proposed` proposal to `status`, answered by `decidedBy` now.
	 *
	 * @returns The proposal as it now is, or `null` (nothing changed) if it is not recorded or not `proposed`,
	 *   e.g. someone else answered it first.
	 */
	answer(input: {
		repo: string;
		issueNumber: number;
		status: ProposalAnswer;
		decidedBy: string;
	}): Promise<ProposalRecord | null>;
	/**
	 * Takes back an {@link answer} whose effect on GitHub failed: moves the proposal back to `proposed` if it is
	 * still at `status` by `decidedBy`, so that it can be answered again.
	 */
	unanswer(input: {
		repo: string;
		issueNumber: number;
		status: ProposalAnswer;
		decidedBy: string;
	}): Promise<void>;
	/**
	 * Returns the proposals waiting on a person since before `before` (Unix epoch milliseconds), oldest first:
	 * those `proposed` since they were posted, and those `rejecting` since 「不採用」 was pressed.
	 */
	unansweredBefore(before: number): Promise<ProposalRecord[]>;
	/**
	 * Moves a proposal still at `status` (`proposed` or `rejecting`) to `expired` now, decided by no one.
	 *
	 * @returns Whether it moved; `false` if it was answered meanwhile.
	 */
	expire(proposal: {
		repo: string;
		issueNumber: number;
		status: RejectableStatus;
	}): Promise<boolean>;
	/**
	 * Takes back an {@link expire} whose close on GitHub failed: moves an `expired` proposal back to `proposal`'s
	 * status, with who decided it and when, as {@link unansweredBefore} returned it.
	 */
	unexpire(
		proposal: Pick<
			ProposalRecord,
			"repo" | "issueNumber" | "status" | "decidedAt" | "decidedBy"
		>,
	): Promise<void>;
}

interface ProposalRow {
	repo: string;
	issue_number: number;
	platform: string;
	channel_id: string;
	thread_id: string;
	status: ProposalStatus;
	created_at: number;
	decided_at: number | null;
	decided_by: string | null;
}

const COLUMNS =
	"repo, issue_number, platform, channel_id, thread_id, status, created_at, decided_at, decided_by";

/** {@link ProposalStore} over D1's `proposals` (migrations/0017_proposals.sql). */
export class D1ProposalStore implements ProposalStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async record(input: {
		repo: RepoName;
		issueNumber: number;
		channel: ChatChannel;
		threadId: string;
	}): Promise<ProposalRecord> {
		const row = await this.#db
			.prepare(
				`INSERT INTO proposals (repo, issue_number, platform, channel_id, thread_id, status, created_at)
				VALUES (?, ?, ?, ?, ?, 'proposed', ?)
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.repo,
				input.issueNumber,
				input.channel.platform,
				input.channel.channelId,
				input.threadId,
				this.#now(),
			)
			.first<ProposalRow>();
		if (row === null) {
			throw new Error(
				`recording the proposal ${input.repo}#${input.issueNumber} returned no row`,
			);
		}
		return recordOf(row);
	}

	async find(
		repo: string,
		issueNumber: number,
	): Promise<ProposalRecord | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM proposals WHERE repo = ? AND issue_number = ?`,
			)
			.bind(repo, issueNumber)
			.first<ProposalRow>();
		return row === null ? null : recordOf(row);
	}

	async findByThread(threadId: string): Promise<ProposalRecord | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM proposals WHERE thread_id = ?
				ORDER BY created_at DESC, issue_number DESC LIMIT 1`,
			)
			.bind(threadId)
			.first<ProposalRow>();
		return row === null ? null : recordOf(row);
	}

	async unansweredCount(repo: string): Promise<number> {
		const count = await this.#db
			.prepare(
				`SELECT COUNT(*) AS unanswered FROM proposals WHERE repo = ? AND ${UNANSWERED}`,
			)
			.bind(repo)
			.first<number>("unanswered");
		return count ?? 0;
	}

	async listForRepo(repo: string, limit: number): Promise<ProposalRecord[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM proposals WHERE repo = ?
				ORDER BY created_at DESC, issue_number DESC LIMIT ?`,
			)
			.bind(repo, limit)
			.all<ProposalRow>();
		return results.map(recordOf);
	}

	async reject(input: {
		repo: string;
		issueNumber: number;
		from: RejectableStatus;
		decidedBy: string;
	}): Promise<ProposalRecord | null> {
		// The status is checked in the same statement, so that a button pressed meanwhile cannot be overwritten.
		const row = await this.#db
			.prepare(
				`UPDATE proposals
				SET status = 'rejected', decided_at = COALESCE(decided_at, ?), decided_by = COALESCE(decided_by, ?)
				WHERE repo = ? AND issue_number = ? AND status = ?
				RETURNING ${COLUMNS}`,
			)
			.bind(
				this.#now(),
				input.decidedBy,
				input.repo,
				input.issueNumber,
				input.from,
			)
			.first<ProposalRow>();
		return row === null ? null : recordOf(row);
	}

	async unreject(input: {
		repo: string;
		issueNumber: number;
		to: RejectableStatus;
	}): Promise<void> {
		const set =
			input.to === "proposed"
				? "status = 'proposed', decided_at = NULL, decided_by = NULL"
				: "status = 'rejecting'";
		await this.#db
			.prepare(
				`UPDATE proposals SET ${set} WHERE repo = ? AND issue_number = ? AND status = 'rejected'`,
			)
			.bind(input.repo, input.issueNumber)
			.run();
	}

	async answer(input: {
		repo: string;
		issueNumber: number;
		status: ProposalAnswer;
		decidedBy: string;
	}): Promise<ProposalRecord | null> {
		// The status is checked in the same statement, so that two presses at once cannot both answer it.
		const row = await this.#db
			.prepare(
				`UPDATE proposals SET status = ?, decided_at = ?, decided_by = ?
				WHERE repo = ? AND issue_number = ? AND status = 'proposed'
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.status,
				this.#now(),
				input.decidedBy,
				input.repo,
				input.issueNumber,
			)
			.first<ProposalRow>();
		return row === null ? null : recordOf(row);
	}

	async unanswer(input: {
		repo: string;
		issueNumber: number;
		status: ProposalAnswer;
		decidedBy: string;
	}): Promise<void> {
		await this.#db
			.prepare(
				`UPDATE proposals SET status = 'proposed', decided_at = NULL, decided_by = NULL
				WHERE repo = ? AND issue_number = ? AND status = ? AND decided_by = ?`,
			)
			.bind(input.repo, input.issueNumber, input.status, input.decidedBy)
			.run();
	}

	async unansweredBefore(before: number): Promise<ProposalRecord[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM proposals
				WHERE ${UNANSWERED} AND COALESCE(decided_at, created_at) < ?
				ORDER BY COALESCE(decided_at, created_at), repo, issue_number`,
			)
			.bind(before)
			.all<ProposalRow>();
		return results.map(recordOf);
	}

	async expire(proposal: {
		repo: string;
		issueNumber: number;
		status: RejectableStatus;
	}): Promise<boolean> {
		// The status is checked in the same statement, so that a reason given meanwhile is not overwritten.
		const result = await this.#db
			.prepare(
				`UPDATE proposals SET status = 'expired', decided_at = ?, decided_by = NULL
				WHERE repo = ? AND issue_number = ? AND status = ?`,
			)
			.bind(this.#now(), proposal.repo, proposal.issueNumber, proposal.status)
			.run();
		return (result.meta.changes ?? 0) > 0;
	}

	async unexpire(
		proposal: Pick<
			ProposalRecord,
			"repo" | "issueNumber" | "status" | "decidedAt" | "decidedBy"
		>,
	): Promise<void> {
		await this.#db
			.prepare(
				`UPDATE proposals SET status = ?, decided_at = ?, decided_by = ?
				WHERE repo = ? AND issue_number = ? AND status = 'expired'`,
			)
			.bind(
				proposal.status,
				proposal.decidedAt,
				proposal.decidedBy,
				proposal.repo,
				proposal.issueNumber,
			)
			.run();
	}
}

function recordOf(row: ProposalRow): ProposalRecord {
	const platform = parsePlatform(row.platform);
	if (platform === null) {
		throw new Error(
			`the proposal ${row.repo}#${row.issue_number} names ${row.platform}, not a platform the agent talks on`,
		);
	}
	return {
		repo: row.repo as RepoName,
		issueNumber: row.issue_number,
		channel: { platform, channelId: row.channel_id },
		threadId: row.thread_id,
		status: row.status,
		createdAt: row.created_at,
		decidedAt: row.decided_at,
		decidedBy: row.decided_by,
	};
}

/** Returns the {@link ProposalStore} over the Worker's D1 database (`DB`). */
export function proposalStoreFor(env: Pick<Env, "DB">): ProposalStore {
	return new D1ProposalStore(env.DB);
}
