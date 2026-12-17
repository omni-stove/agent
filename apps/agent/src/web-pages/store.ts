import { parsePlatform } from "../chat/platforms";
import type { ChatUser, Env } from "../types";

/** An in-house page `web_page` published, as D1's `web_pages` keeps it; its HTML is in the bucket at {@link webPageKey}. */
export interface WebPage {
	/** Random, of 128 bits or more ({@link newWebPageId}); the last part of its URL. */
	id: string;
	title: string;
	createdBy: ChatUser;
	/** The Chat SDK thread ID of the thread it was made in. */
	threadId: string;
	/** Unix epoch milliseconds. */
	createdAt: number;
	/** Unix epoch milliseconds of the last `publish` or `update`. */
	updatedAt: number;
	/** Unix epoch milliseconds; `null` while it is up. */
	withdrawnAt: number | null;
}

/** The records of the published pages. Get the Worker's with {@link webPagesFor}. */
export interface WebPageStore {
	/** Records a page just published, as made by `createdBy` in thread `threadId` now. */
	create(page: {
		id: string;
		title: string;
		createdBy: ChatUser;
		threadId: string;
	}): Promise<WebPage>;
	/** Returns the page `id`, withdrawn or not; `null` when there is none. */
	find(id: string): Promise<WebPage | null>;
	/** Returns the pages made in thread `threadId` that are up, the oldest first. */
	listInThread(threadId: string): Promise<WebPage[]>;
	/**
	 * Records that the page `id` was rewritten now, under `title`.
	 *
	 * @returns The page as it is now; `null` when none is up under `id`.
	 */
	update(id: string, title: string): Promise<WebPage | null>;
	/**
	 * Records that the page `id` was withdrawn now.
	 *
	 * @returns The page as it is now; `null` when none is up under `id`.
	 */
	withdraw(id: string): Promise<WebPage | null>;
}

/** The key in the `SNAPSHOTS` bucket of the HTML of the page `id`, which the pages Worker serves. */
export function webPageKey(id: string): string {
	return `pages/${id}.html`;
}

/** Characters of a page ID: base64url. */
export const WEB_PAGE_ID = /^[A-Za-z0-9_-]{22,64}$/;

// 144 bits: above the 128 that keep the URL from being guessed, and a whole number of base64 characters.
const ID_BYTES = 18;

/** Returns a new page ID: {@link ID_BYTES} random bytes as base64url. */
export function newWebPageId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(ID_BYTES));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

interface WebPageRow {
	id: string;
	title: string;
	created_by_platform: string;
	created_by_user_id: string;
	thread_id: string;
	created_at: number;
	updated_at: number;
	withdrawn_at: number | null;
}

const COLUMNS =
	"id, title, created_by_platform, created_by_user_id, thread_id, created_at, updated_at, withdrawn_at";

/** {@link WebPageStore} over D1's `web_pages` (migrations/0029_web_pages.sql). */
export class D1WebPageStore implements WebPageStore {
	readonly #db: D1Database;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(db: D1Database, now: () => number = Date.now) {
		this.#db = db;
		this.#now = now;
	}

	async create(page: {
		id: string;
		title: string;
		createdBy: ChatUser;
		threadId: string;
	}): Promise<WebPage> {
		const now = this.#now();
		await this.#db
			.prepare(
				`INSERT INTO web_pages (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
			)
			.bind(
				page.id,
				page.title,
				page.createdBy.platform,
				page.createdBy.userId,
				page.threadId,
				now,
				now,
			)
			.run();
		return { ...page, createdAt: now, updatedAt: now, withdrawnAt: null };
	}

	async find(id: string): Promise<WebPage | null> {
		const row = await this.#db
			.prepare(`SELECT ${COLUMNS} FROM web_pages WHERE id = ?`)
			.bind(id)
			.first<WebPageRow>();
		return row === null ? null : toPage(row);
	}

	async listInThread(threadId: string): Promise<WebPage[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM web_pages WHERE thread_id = ? AND withdrawn_at IS NULL ORDER BY created_at, id`,
			)
			.bind(threadId)
			.all<WebPageRow>();
		return results.map(toPage);
	}

	async update(id: string, title: string): Promise<WebPage | null> {
		const { meta } = await this.#db
			.prepare(
				"UPDATE web_pages SET title = ?, updated_at = ? WHERE id = ? AND withdrawn_at IS NULL",
			)
			.bind(title, this.#now(), id)
			.run();
		return meta.changes > 0 ? this.find(id) : null;
	}

	async withdraw(id: string): Promise<WebPage | null> {
		const { meta } = await this.#db
			.prepare(
				"UPDATE web_pages SET withdrawn_at = ? WHERE id = ? AND withdrawn_at IS NULL",
			)
			.bind(this.#now(), id)
			.run();
		return meta.changes > 0 ? this.find(id) : null;
	}
}

/** Returns the {@link D1WebPageStore} over the Worker's D1 database. */
export function webPagesFor(env: Pick<Env, "DB">): WebPageStore {
	return new D1WebPageStore(env.DB);
}

function toPage(row: WebPageRow): WebPage {
	const platform = parsePlatform(row.created_by_platform);
	if (platform === null) {
		throw new Error(
			`web_pages ${row.id} refers to unknown platform ${row.created_by_platform}`,
		);
	}
	return {
		id: row.id,
		title: row.title,
		createdBy: { platform, userId: row.created_by_user_id },
		threadId: row.thread_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		withdrawnAt: row.withdrawn_at,
	};
}
