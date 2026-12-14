import type { ChatChannel } from "../channels/resolver";
import { parsePlatform } from "../chat/platforms";
import type { Env, RepoName } from "../types";
import type { ReleaseDemoScript, ReleaseDemoWebhook } from "./types";

/**
 * Where a demo's draft stands (migrations/0022_release_demos.sql): `drafted` until someone answers its card, then
 * `publishing` → `published`, `discarding` → `discarded`, or `remaking` (waiting for what to change) →
 * `regenerating` (release-demo.yml dispatched again). A draft whose remake came back is `discarding`.
 */
export type ReleaseDemoStatus =
	| "drafted"
	| "publishing"
	| "published"
	| "remaking"
	| "regenerating"
	| "discarding"
	| "discarded";

/** The statuses a person moves a draft to, each of which records who did it. */
export type ReleaseDemoDecision = Extract<
	ReleaseDemoStatus,
	"publishing" | "remaking" | "regenerating" | "discarding"
>;

/** The URLs of a demo's files, as the webhook's `urls`. */
export type ReleaseDemoUrls = ReleaseDemoWebhook["urls"];

/** One PR a demo shows, as the webhook's `prs`. */
export type ReleaseDemoPullRequest = ReleaseDemoWebhook["prs"][number];

/** One scene that was shown as a card because shooting it failed, as the webhook's `fallbacks`. */
export type ReleaseDemoFallback = ReleaseDemoWebhook["fallbacks"][number];

/** One draft of a release's demo video, and the card it was posted with. */
export interface ReleaseDemoRecord {
	/** The draft's id in release-demo.yml (32 lowercase hex digits). */
	draftId: string;
	/** The repo of release-demo.yml's caller, which the agent dispatches it on again. */
	repo: RepoName;
	product: string;
	version: string;
	range: { base: string; head: string };
	/** The draft this one remade, or `null` for a first draft. */
	previousDraftId: string | null;
	/** The channel the card was posted to. */
	channel: ChatChannel;
	/** The Chat SDK thread ID of the card's thread. */
	threadId: string;
	status: ReleaseDemoStatus;
	/** The draft's URLs (under `drafts/<draftId>/`). */
	urls: ReleaseDemoUrls;
	script: ReleaseDemoScript;
	prs: ReleaseDemoPullRequest[];
	fallbacks: ReleaseDemoFallback[];
	/** The public URLs (under `<product>/<version>/`); `null` until published. */
	publishedUrls: ReleaseDemoUrls | null;
	/** The release-demo.yml run that made the draft. */
	runUrl: string;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** When it last left `drafted`, in Unix epoch milliseconds; `null` while drafted. */
	decidedAt: number | null;
	/** The GitHub login of who last moved it out of `drafted`; `null` while drafted. */
	decidedBy: string | null;
}

/** What {@link ReleaseDemoStore.record} takes: a draft just posted. */
export type NewReleaseDemo = Omit<
	ReleaseDemoRecord,
	| "status"
	| "publishedUrls"
	| "createdAt"
	| "decidedAt"
	| "decidedBy"
	| "channel"
> & { channel: ChatChannel };

/** The drafts of the demo videos posted to the channels, kept in D1's `release_demos`. */
export interface ReleaseDemoStore {
	/**
	 * Records a draft just posted, as `drafted` from now.
	 *
	 * @throws If `draftId` is already recorded.
	 */
	record(input: NewReleaseDemo): Promise<ReleaseDemoRecord>;
	/** Returns the draft `draftId`, or `null`. */
	find(draftId: string): Promise<ReleaseDemoRecord | null>;
	/**
	 * Returns the latest draft posted in the thread `threadId`, or `null` when the thread is no demo card's, so that
	 * a reply in a card's thread can be read as about that draft.
	 */
	findByThread(threadId: string): Promise<ReleaseDemoRecord | null>;
	/** Returns up to `limit` of `repo`'s drafts (matched case-insensitively), newest first, in any status. */
	listForRepo(repo: string, limit: number): Promise<ReleaseDemoRecord[]>;
	/**
	 * Moves the draft from one of `from` to `to`, by `decidedBy` now. The status is checked in the same statement,
	 * so that two answers at once cannot both move it.
	 *
	 * @returns The draft as it now is, or `null` (nothing changed) if it is not recorded or not at one of `from`.
	 */
	decide(input: {
		draftId: string;
		from: readonly ReleaseDemoStatus[];
		to: ReleaseDemoDecision;
		decidedBy: string;
	}): Promise<ReleaseDemoRecord | null>;
	/**
	 * Moves the draft from `from` back to `drafted`, dropping who decided it: a dispatch or a run that failed, or a
	 * remake that came back with nothing to show.
	 *
	 * @returns The draft as it now is, or `null` if it was not at `from`.
	 */
	reopen(
		draftId: string,
		from: ReleaseDemoStatus,
	): Promise<ReleaseDemoRecord | null>;
	/**
	 * Moves a `publishing` draft to `published` with its public URLs.
	 *
	 * @returns The draft as it now is, or `null` if it was not `publishing`.
	 */
	published(
		draftId: string,
		urls: ReleaseDemoUrls,
	): Promise<ReleaseDemoRecord | null>;
	/**
	 * Moves a `discarding` draft to `discarded`.
	 *
	 * @returns The draft as it now is, or `null` if it was not `discarding`.
	 */
	discarded(draftId: string): Promise<ReleaseDemoRecord | null>;
}

interface ReleaseDemoRow {
	draft_id: string;
	repo: string;
	product: string;
	version: string;
	range_base: string;
	range_head: string;
	previous_draft_id: string | null;
	platform: string;
	channel_id: string;
	thread_id: string;
	status: ReleaseDemoStatus;
	urls: string;
	script: string;
	prs: string;
	fallbacks: string;
	published_urls: string | null;
	run_url: string;
	created_at: number;
	decided_at: number | null;
	decided_by: string | null;
}

const COLUMNS =
	"draft_id, repo, product, version, range_base, range_head, previous_draft_id, platform, channel_id, thread_id, status, urls, script, prs, fallbacks, published_urls, run_url, created_at, decided_at, decided_by";

/** {@link ReleaseDemoStore} over D1's `release_demos` (migrations/0022_release_demos.sql). */
export class D1ReleaseDemoStore implements ReleaseDemoStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async record(input: NewReleaseDemo): Promise<ReleaseDemoRecord> {
		const row = await this.#db
			.prepare(
				`INSERT INTO release_demos (draft_id, repo, product, version, range_base, range_head, previous_draft_id,
					platform, channel_id, thread_id, status, urls, script, prs, fallbacks, run_url, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'drafted', ?, ?, ?, ?, ?, ?)
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.draftId,
				input.repo,
				input.product,
				input.version,
				input.range.base,
				input.range.head,
				input.previousDraftId,
				input.channel.platform,
				input.channel.channelId,
				input.threadId,
				JSON.stringify(input.urls),
				JSON.stringify(input.script),
				JSON.stringify(input.prs),
				JSON.stringify(input.fallbacks),
				input.runUrl,
				this.#now(),
			)
			.first<ReleaseDemoRow>();
		if (row === null) {
			throw new Error(`recording the draft ${input.draftId} returned no row`);
		}
		return recordOf(row);
	}

	async find(draftId: string): Promise<ReleaseDemoRecord | null> {
		const row = await this.#db
			.prepare(`SELECT ${COLUMNS} FROM release_demos WHERE draft_id = ?`)
			.bind(draftId)
			.first<ReleaseDemoRow>();
		return row === null ? null : recordOf(row);
	}

	async findByThread(threadId: string): Promise<ReleaseDemoRecord | null> {
		const row = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM release_demos WHERE thread_id = ?
				ORDER BY created_at DESC, rowid DESC LIMIT 1`,
			)
			.bind(threadId)
			.first<ReleaseDemoRow>();
		return row === null ? null : recordOf(row);
	}

	async listForRepo(repo: string, limit: number): Promise<ReleaseDemoRecord[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM release_demos WHERE repo = ?
				ORDER BY created_at DESC, rowid DESC LIMIT ?`,
			)
			.bind(repo, limit)
			.all<ReleaseDemoRow>();
		return results.map(recordOf);
	}

	async decide(input: {
		draftId: string;
		from: readonly ReleaseDemoStatus[];
		to: ReleaseDemoDecision;
		decidedBy: string;
	}): Promise<ReleaseDemoRecord | null> {
		if (input.from.length === 0) {
			return null;
		}
		const row = await this.#db
			.prepare(
				`UPDATE release_demos SET status = ?, decided_at = ?, decided_by = ?
				WHERE draft_id = ? AND status IN (${input.from.map(() => "?").join(", ")})
				RETURNING ${COLUMNS}`,
			)
			.bind(
				input.to,
				this.#now(),
				input.decidedBy,
				input.draftId,
				...input.from,
			)
			.first<ReleaseDemoRow>();
		return row === null ? null : recordOf(row);
	}

	async reopen(
		draftId: string,
		from: ReleaseDemoStatus,
	): Promise<ReleaseDemoRecord | null> {
		const row = await this.#db
			.prepare(
				`UPDATE release_demos SET status = 'drafted', decided_at = NULL, decided_by = NULL
				WHERE draft_id = ? AND status = ?
				RETURNING ${COLUMNS}`,
			)
			.bind(draftId, from)
			.first<ReleaseDemoRow>();
		return row === null ? null : recordOf(row);
	}

	async published(
		draftId: string,
		urls: ReleaseDemoUrls,
	): Promise<ReleaseDemoRecord | null> {
		const row = await this.#db
			.prepare(
				`UPDATE release_demos SET status = 'published', published_urls = ?
				WHERE draft_id = ? AND status = 'publishing'
				RETURNING ${COLUMNS}`,
			)
			.bind(JSON.stringify(urls), draftId)
			.first<ReleaseDemoRow>();
		return row === null ? null : recordOf(row);
	}

	async discarded(draftId: string): Promise<ReleaseDemoRecord | null> {
		const row = await this.#db
			.prepare(
				`UPDATE release_demos SET status = 'discarded'
				WHERE draft_id = ? AND status = 'discarding'
				RETURNING ${COLUMNS}`,
			)
			.bind(draftId)
			.first<ReleaseDemoRow>();
		return row === null ? null : recordOf(row);
	}
}

function recordOf(row: ReleaseDemoRow): ReleaseDemoRecord {
	const platform = parsePlatform(row.platform);
	if (platform === null) {
		throw new Error(
			`the draft ${row.draft_id} names ${row.platform}, not a platform the agent talks on`,
		);
	}
	return {
		draftId: row.draft_id,
		repo: row.repo as RepoName,
		product: row.product,
		version: row.version,
		range: { base: row.range_base, head: row.range_head },
		previousDraftId: row.previous_draft_id,
		channel: { platform, channelId: row.channel_id },
		threadId: row.thread_id,
		status: row.status,
		urls: JSON.parse(row.urls) as ReleaseDemoUrls,
		script: JSON.parse(row.script) as ReleaseDemoScript,
		prs: JSON.parse(row.prs) as ReleaseDemoPullRequest[],
		fallbacks: JSON.parse(row.fallbacks) as ReleaseDemoFallback[],
		publishedUrls:
			row.published_urls === null
				? null
				: (JSON.parse(row.published_urls) as ReleaseDemoUrls),
		runUrl: row.run_url,
		createdAt: row.created_at,
		decidedAt: row.decided_at,
		decidedBy: row.decided_by,
	};
}

/** Returns the {@link ReleaseDemoStore} over the Worker's D1 database (`DB`). */
export function releaseDemoStoreFor(env: Pick<Env, "DB">): ReleaseDemoStore {
	return new D1ReleaseDemoStore(env.DB);
}
