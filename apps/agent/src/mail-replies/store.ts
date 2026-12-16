import type { ChatChannel } from "../channels/resolver";
import { parsePlatform } from "../chat/platforms";
import { type Locale, parseLocale } from "../i18n/locale";
import type { ChatUser, Env, Platform, RepoName } from "../types";
import {
	isOpenMailJobStatus,
	type MailConfidentialChannel,
	type MailJob,
	type MailJobStatus,
	type MailWatch,
	type NewMailJob,
	type NewMailWatch,
	OPEN_MAIL_JOB_STATUSES,
	type SavedMailDraft,
} from "./types";

/** What {@link MailReplyStore.advance} writes along with the status; a field left out is kept as it is. */
export interface MailJobChanges {
	threadId?: string;
	investigationId?: string;
	investigationAnswer?: string;
	draft?: SavedMailDraft;
}

/**
 * The watches, the messages being answered and the confidential channels, kept in D1
 * (migrations/0032_mail_replies.sql).
 *
 * Every change of a message's status checks, in the same statement, the status it moves from and that no other
 * process holds it, so that two processes at once never move one message twice.
 */
export interface MailReplyStore {
	/** Registers a watch, not checked yet. @throws If its owner is not registered. */
	addWatch(input: NewMailWatch): Promise<MailWatch>;
	/** Returns the watch `id`, stopped or not, or `null`. */
	findWatch(id: number): Promise<MailWatch | null>;
	/** Returns the watches in use, the least recently checked first (those never checked before the others). */
	activeWatches(): Promise<MailWatch[]>;
	/** Returns `owner`'s watches in use, oldest first. */
	watchesOf(owner: ChatUser): Promise<MailWatch[]>;
	/**
	 * Stops `owner`'s watch `id` now.
	 *
	 * @returns The watch as it now is, or `null` if `owner` has no such watch in use.
	 */
	stopWatch(id: number, owner: ChatUser): Promise<MailWatch | null>;
	/** Records that the watch `id` was checked at `at` (Unix epoch milliseconds). */
	markChecked(id: number, at: number): Promise<void>;

	/**
	 * Takes a message as `received`. A watch takes each message once: when its watch already took it, nothing is
	 * written and that one is returned with `created: false`. One asked for by hand is always taken anew.
	 *
	 * @throws If its person is not registered or its watch is not recorded.
	 */
	receive(input: NewMailJob): Promise<{ job: MailJob; created: boolean }>;
	/** Returns the message `id`, or `null`. */
	findJob(id: number): Promise<MailJob | null>;
	/**
	 * Returns the newest of `requester`'s messages still going ({@link OPEN_MAIL_JOB_STATUSES}) for the Gmail message
	 * `gmailMessageId`, from a watch or by hand, or `null` when none is.
	 */
	openJobFor(input: {
		requester: ChatUser;
		gmailMessageId: string;
	}): Promise<MailJob | null>;
	/** Returns the message that asked the investigation `investigationId`, or `null`. */
	findJobByInvestigation(investigationId: string): Promise<MailJob | null>;
	/**
	 * Returns up to `limit` messages still going ({@link OPEN_MAIL_JOB_STATUSES}) not changed since `updatedBefore`
	 * (Unix epoch milliseconds, exclusive), the least recently changed first, held by a process or not.
	 */
	openJobs(input: { updatedBefore: number; limit: number }): Promise<MailJob[]>;
	/**
	 * Holds the message `id` for `leaseMs` milliseconds from now, if it is still going and no other process holds it.
	 *
	 * @returns The message with its new lease, or `null` if it is not recorded, has ended, or is held.
	 */
	claim(input: { id: number; leaseMs: number }): Promise<MailJob | null>;
	/**
	 * Moves the message `id` from `from` to `to` with `changes`. With `lease`, it has to be the one holding the message,
	 * which keeps holding it unless `to` ends it; without, no process may hold it. A lease that ran out holds nothing.
	 *
	 * @returns The message as it now is, or `null` (nothing changed) if it is not recorded, not at `from`, or held by
	 *   another process.
	 */
	advance(input: {
		id: number;
		from: MailJobStatus;
		to: MailJobStatus;
		lease?: string;
		changes?: MailJobChanges;
	}): Promise<MailJob | null>;
	/**
	 * Lets go of the message `id` held with `lease`.
	 *
	 * @returns The message as it now is, or `null` if `lease` does not hold it.
	 */
	release(input: { id: number; lease: string }): Promise<MailJob | null>;
	/**
	 * Ends as `superseded` every message of `requester`'s Gmail thread `gmailThreadId` still going and taken before the
	 * message `newerId`, held or not: the process holding one finds it moved at its next step.
	 *
	 * @returns The messages ended, oldest first.
	 */
	supersede(input: {
		requester: ChatUser;
		gmailThreadId: string;
		newerId: number;
	}): Promise<MailJob[]>;
	/** Returns `requester`'s messages at one of `statuses` not told in a digest yet, oldest first. */
	undigested(input: {
		requester: ChatUser;
		statuses: readonly MailJobStatus[];
	}): Promise<MailJob[]>;
	/**
	 * Records that the messages `ids` were told in a digest now; one already told keeps its time.
	 *
	 * @returns How many were recorded.
	 */
	markDigested(ids: readonly number[]): Promise<number>;

	/** Returns the confidential channel of `platform`'s workspace, or `null` when none is set. */
	confidentialChannel(
		platform: Platform,
	): Promise<MailConfidentialChannel | null>;
	/** Sets the confidential channel of `channel`'s workspace to `channel`, as `updatedBy` (a GitHub login). */
	setConfidentialChannel(input: {
		channel: ChatChannel;
		updatedBy: string;
	}): Promise<MailConfidentialChannel>;
	/**
	 * Removes the confidential channel of `platform`'s workspace.
	 *
	 * @returns Whether there was one.
	 */
	clearConfidentialChannel(platform: Platform): Promise<boolean>;
}

interface WatchRow {
	id: number;
	platform: string;
	user_id: string;
	github_login: string;
	query: string;
	channel_id: string;
	repo: string;
	locale: string;
	created_at: number;
	checked_at: number | null;
	stopped_at: number | null;
}

interface JobRow {
	id: number;
	watch_id: number | null;
	platform: string;
	user_id: string;
	github_login: string;
	gmail_message_id: string;
	gmail_thread_id: string;
	repo: string;
	channel_id: string;
	thread_id: string | null;
	locale: string;
	investigation_id: string | null;
	investigation_answer: string | null;
	status: MailJobStatus;
	draft_id: string | null;
	draft_url: string | null;
	digested_at: number | null;
	lease_token: string | null;
	lease_until: number | null;
	created_at: number;
	updated_at: number;
}

interface ConfidentialRow {
	platform: string;
	channel_id: string;
	updated_by: string;
	updated_at: number;
}

const WATCH_COLUMNS =
	"id, platform, user_id, github_login, query, channel_id, repo, locale, created_at, checked_at, stopped_at";

const JOB_COLUMNS =
	"id, watch_id, platform, user_id, github_login, gmail_message_id, gmail_thread_id, repo, channel_id, thread_id, locale, investigation_id, investigation_answer, status, draft_id, draft_url, digested_at, lease_token, lease_until, created_at, updated_at";

const OPEN_STATUSES_SQL = OPEN_MAIL_JOB_STATUSES.map(
	(status) => `'${status}'`,
).join(", ");

// D1 caps a statement's bound parameters at 100.
const MAX_IDS_PER_STATEMENT = 90;

/** {@link MailReplyStore} over D1 (migrations/0032_mail_replies.sql). */
export class D1MailReplyStore implements MailReplyStore {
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

	async addWatch(input: NewMailWatch): Promise<MailWatch> {
		const row = await this.#db
			.prepare(
				`INSERT INTO mail_watches (platform, user_id, github_login, query, channel_id, repo, locale, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				RETURNING ${WATCH_COLUMNS}`,
			)
			.bind(
				input.owner.platform,
				input.owner.userId,
				input.owner.githubLogin,
				input.query,
				input.channel.channelId,
				input.repo,
				input.locale,
				this.#now(),
			)
			.first<WatchRow>();
		if (row === null) {
			throw new Error("registering the mail watch returned no row");
		}
		return watchOf(row);
	}

	async findWatch(id: number): Promise<MailWatch | null> {
		const row = await this.#db
			.prepare(`SELECT ${WATCH_COLUMNS} FROM mail_watches WHERE id = ?`)
			.bind(id)
			.first<WatchRow>();
		return row === null ? null : watchOf(row);
	}

	async activeWatches(): Promise<MailWatch[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${WATCH_COLUMNS} FROM mail_watches WHERE stopped_at IS NULL
				ORDER BY checked_at IS NOT NULL, checked_at, id`,
			)
			.all<WatchRow>();
		return results.map(watchOf);
	}

	async watchesOf(owner: ChatUser): Promise<MailWatch[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${WATCH_COLUMNS} FROM mail_watches
				WHERE platform = ? AND user_id = ? AND stopped_at IS NULL
				ORDER BY created_at, id`,
			)
			.bind(owner.platform, owner.userId)
			.all<WatchRow>();
		return results.map(watchOf);
	}

	async stopWatch(id: number, owner: ChatUser): Promise<MailWatch | null> {
		const row = await this.#db
			.prepare(
				`UPDATE mail_watches SET stopped_at = ?
				WHERE id = ? AND platform = ? AND user_id = ? AND stopped_at IS NULL
				RETURNING ${WATCH_COLUMNS}`,
			)
			.bind(this.#now(), id, owner.platform, owner.userId)
			.first<WatchRow>();
		return row === null ? null : watchOf(row);
	}

	async markChecked(id: number, at: number): Promise<void> {
		await this.#db
			.prepare("UPDATE mail_watches SET checked_at = ? WHERE id = ?")
			.bind(at, id)
			.run();
	}

	async receive(
		input: NewMailJob,
	): Promise<{ job: MailJob; created: boolean }> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`INSERT INTO mail_jobs (watch_id, platform, user_id, github_login, gmail_message_id, gmail_thread_id, repo,
					channel_id, locale, status, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)
				ON CONFLICT (watch_id, gmail_message_id) WHERE watch_id IS NOT NULL DO NOTHING
				RETURNING ${JOB_COLUMNS}`,
			)
			.bind(
				input.watchId,
				input.requester.platform,
				input.requester.userId,
				input.requester.githubLogin,
				input.gmailMessageId,
				input.gmailThreadId,
				input.repo,
				input.channel.channelId,
				input.locale,
				now,
				now,
			)
			.first<JobRow>();
		if (row !== null) {
			return { job: jobOf(row), created: true };
		}
		let existing: JobRow | null = null;
		if (input.watchId !== null) {
			existing = await this.#db
				.prepare(
					`SELECT ${JOB_COLUMNS} FROM mail_jobs WHERE watch_id = ? AND gmail_message_id = ?`,
				)
				.bind(input.watchId, input.gmailMessageId)
				.first<JobRow>();
		}
		if (existing === null) {
			throw new Error(
				`taking the message ${input.gmailMessageId} of watch ${input.watchId ?? "-"} returned no row`,
			);
		}
		return { job: jobOf(existing), created: false };
	}

	async findJob(id: number): Promise<MailJob | null> {
		const row = await this.#db
			.prepare(`SELECT ${JOB_COLUMNS} FROM mail_jobs WHERE id = ?`)
			.bind(id)
			.first<JobRow>();
		return row === null ? null : jobOf(row);
	}

	async openJobFor(input: {
		requester: ChatUser;
		gmailMessageId: string;
	}): Promise<MailJob | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${JOB_COLUMNS} FROM mail_jobs
				WHERE platform = ? AND user_id = ? AND gmail_message_id = ? AND status IN (${OPEN_STATUSES_SQL})
				ORDER BY id DESC
				LIMIT 1`,
			)
			.bind(
				input.requester.platform,
				input.requester.userId,
				input.gmailMessageId,
			)
			.first<JobRow>();
		return row === null ? null : jobOf(row);
	}

	async findJobByInvestigation(
		investigationId: string,
	): Promise<MailJob | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${JOB_COLUMNS} FROM mail_jobs WHERE investigation_id = ?`,
			)
			.bind(investigationId)
			.first<JobRow>();
		return row === null ? null : jobOf(row);
	}

	async openJobs(input: {
		updatedBefore: number;
		limit: number;
	}): Promise<MailJob[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${JOB_COLUMNS} FROM mail_jobs
				WHERE status IN (${OPEN_STATUSES_SQL}) AND updated_at < ?
				ORDER BY updated_at, id
				LIMIT ?`,
			)
			.bind(input.updatedBefore, input.limit)
			.all<JobRow>();
		return results.map(jobOf);
	}

	async claim(input: { id: number; leaseMs: number }): Promise<MailJob | null> {
		const now = this.#now();
		const row = await this.#db
			.prepare(
				`UPDATE mail_jobs SET lease_token = ?, lease_until = ?
				WHERE id = ? AND status IN (${OPEN_STATUSES_SQL}) AND (lease_token IS NULL OR lease_until <= ?)
				RETURNING ${JOB_COLUMNS}`,
			)
			.bind(this.#newLease(), now + input.leaseMs, input.id, now)
			.first<JobRow>();
		return row === null ? null : jobOf(row);
	}

	async advance(input: {
		id: number;
		from: MailJobStatus;
		to: MailJobStatus;
		lease?: string;
		changes?: MailJobChanges;
	}): Promise<MailJob | null> {
		const now = this.#now();
		const changes = input.changes ?? {};
		const set: string[] = ["status = ?", "updated_at = ?"];
		const values: (string | number | null)[] = [input.to, now];
		const assign = (column: string, value: string | undefined) => {
			if (value !== undefined) {
				set.push(`${column} = ?`);
				values.push(value);
			}
		};
		assign("thread_id", changes.threadId);
		assign("investigation_id", changes.investigationId);
		assign("investigation_answer", changes.investigationAnswer);
		assign("draft_id", changes.draft?.id);
		assign("draft_url", changes.draft?.url);
		// An ended message cannot be held (a CHECK of mail_jobs), and without a lease the caller holds nothing to keep.
		if (input.lease === undefined || !isOpenMailJobStatus(input.to)) {
			set.push("lease_token = NULL", "lease_until = NULL");
		}
		const held =
			input.lease === undefined
				? "(lease_token IS NULL OR lease_until <= ?)"
				: "lease_token = ? AND lease_until > ?";
		const heldValues = input.lease === undefined ? [now] : [input.lease, now];
		const row = await this.#db
			.prepare(
				`UPDATE mail_jobs SET ${set.join(", ")}
				WHERE id = ? AND status = ? AND ${held}
				RETURNING ${JOB_COLUMNS}`,
			)
			.bind(...values, input.id, input.from, ...heldValues)
			.first<JobRow>();
		return row === null ? null : jobOf(row);
	}

	async release(input: { id: number; lease: string }): Promise<MailJob | null> {
		const row = await this.#db
			.prepare(
				`UPDATE mail_jobs SET lease_token = NULL, lease_until = NULL
				WHERE id = ? AND lease_token = ?
				RETURNING ${JOB_COLUMNS}`,
			)
			.bind(input.id, input.lease)
			.first<JobRow>();
		return row === null ? null : jobOf(row);
	}

	async supersede(input: {
		requester: ChatUser;
		gmailThreadId: string;
		newerId: number;
	}): Promise<MailJob[]> {
		const { results } = await this.#db
			.prepare(
				`UPDATE mail_jobs SET status = 'superseded', lease_token = NULL, lease_until = NULL, updated_at = ?
				WHERE platform = ? AND user_id = ? AND gmail_thread_id = ? AND id < ?
					AND status IN (${OPEN_STATUSES_SQL})
				RETURNING ${JOB_COLUMNS}`,
			)
			.bind(
				this.#now(),
				input.requester.platform,
				input.requester.userId,
				input.gmailThreadId,
				input.newerId,
			)
			.all<JobRow>();
		// RETURNING gives the rows in no promised order.
		return results.map(jobOf).sort((a, b) => a.id - b.id);
	}

	async undigested(input: {
		requester: ChatUser;
		statuses: readonly MailJobStatus[];
	}): Promise<MailJob[]> {
		if (input.statuses.length === 0) {
			return [];
		}
		const { results } = await this.#db
			.prepare(
				`SELECT ${JOB_COLUMNS} FROM mail_jobs
				WHERE platform = ? AND user_id = ? AND digested_at IS NULL
					AND status IN (${input.statuses.map(() => "?").join(", ")})
				ORDER BY created_at, id`,
			)
			.bind(input.requester.platform, input.requester.userId, ...input.statuses)
			.all<JobRow>();
		return results.map(jobOf);
	}

	async markDigested(ids: readonly number[]): Promise<number> {
		if (ids.length === 0) {
			return 0;
		}
		const now = this.#now();
		const statements: D1PreparedStatement[] = [];
		for (let start = 0; start < ids.length; start += MAX_IDS_PER_STATEMENT) {
			const chunk = ids.slice(start, start + MAX_IDS_PER_STATEMENT);
			statements.push(
				this.#db
					.prepare(
						`UPDATE mail_jobs SET digested_at = ?
						WHERE digested_at IS NULL AND id IN (${chunk.map(() => "?").join(", ")})
						RETURNING id`,
					)
					.bind(now, ...chunk),
			);
		}
		const results = await this.#db.batch<{ id: number }>(statements);
		return results.reduce((sum, result) => sum + result.results.length, 0);
	}

	async confidentialChannel(
		platform: Platform,
	): Promise<MailConfidentialChannel | null> {
		const row = await this.#db
			.prepare(
				"SELECT platform, channel_id, updated_by, updated_at FROM mail_confidential_channels WHERE platform = ?",
			)
			.bind(platform)
			.first<ConfidentialRow>();
		return row === null ? null : confidentialOf(row);
	}

	async setConfidentialChannel(input: {
		channel: ChatChannel;
		updatedBy: string;
	}): Promise<MailConfidentialChannel> {
		const row = await this.#db
			.prepare(
				`INSERT INTO mail_confidential_channels (platform, channel_id, updated_by, updated_at)
				VALUES (?, ?, ?, ?)
				ON CONFLICT (platform) DO UPDATE SET
					channel_id = excluded.channel_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at
				RETURNING platform, channel_id, updated_by, updated_at`,
			)
			.bind(
				input.channel.platform,
				input.channel.channelId,
				input.updatedBy,
				this.#now(),
			)
			.first<ConfidentialRow>();
		if (row === null) {
			throw new Error("setting the confidential mail channel returned no row");
		}
		return confidentialOf(row);
	}

	async clearConfidentialChannel(platform: Platform): Promise<boolean> {
		const result = await this.#db
			.prepare("DELETE FROM mail_confidential_channels WHERE platform = ?")
			.bind(platform)
			.run();
		return (result.meta.changes ?? 0) > 0;
	}
}

function platformOf(value: string, what: string): Platform {
	const platform = parsePlatform(value);
	if (platform === null) {
		throw new Error(
			`${what} names ${value}, not a platform the agent talks on`,
		);
	}
	return platform;
}

function localeOf(value: string, what: string): Locale {
	const locale = parseLocale(value);
	if (locale === null) {
		throw new Error(
			`${what} names ${value}, not a language the agent writes in`,
		);
	}
	return locale;
}

function watchOf(row: WatchRow): MailWatch {
	const what = `the mail watch ${row.id}`;
	const platform = platformOf(row.platform, what);
	return {
		id: row.id,
		owner: { platform, userId: row.user_id, githubLogin: row.github_login },
		query: row.query,
		channel: { platform, channelId: row.channel_id },
		repo: row.repo as RepoName,
		locale: localeOf(row.locale, what),
		createdAt: row.created_at,
		checkedAt: row.checked_at,
		stoppedAt: row.stopped_at,
	};
}

function jobOf(row: JobRow): MailJob {
	const what = `the mail job ${row.id}`;
	const platform = platformOf(row.platform, what);
	return {
		id: row.id,
		watchId: row.watch_id,
		requester: {
			platform,
			userId: row.user_id,
			githubLogin: row.github_login,
		},
		gmailMessageId: row.gmail_message_id,
		gmailThreadId: row.gmail_thread_id,
		repo: row.repo as RepoName,
		channel: { platform, channelId: row.channel_id },
		threadId: row.thread_id,
		locale: localeOf(row.locale, what),
		investigationId: row.investigation_id,
		investigationAnswer: row.investigation_answer,
		status: row.status,
		draft:
			row.draft_id === null || row.draft_url === null
				? null
				: { id: row.draft_id, url: row.draft_url },
		digestedAt: row.digested_at,
		lease:
			row.lease_token === null || row.lease_until === null
				? null
				: { token: row.lease_token, until: row.lease_until },
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function confidentialOf(row: ConfidentialRow): MailConfidentialChannel {
	return {
		channel: {
			platform: platformOf(row.platform, "the confidential mail channel"),
			channelId: row.channel_id,
		},
		updatedBy: row.updated_by,
		updatedAt: row.updated_at,
	};
}

/** Returns the {@link MailReplyStore} over the Worker's D1 database (`DB`). */
export function mailReplyStoreFor(env: Pick<Env, "DB">): MailReplyStore {
	return new D1MailReplyStore(env.DB);
}
