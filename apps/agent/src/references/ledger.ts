import type {
	ListedReference,
	ReferenceLedger,
	ReferenceSnapshot,
	StoredReference,
} from "./types";

/** The part of the `SNAPSHOTS` binding the ledger uses. */
export type SnapshotBucket = Pick<R2Bucket, "put" | "delete">;

/**
 * The parent issues' materials in D1's `issue_references`, with each original in the `SNAPSHOTS` R2 bucket at
 * `references/<id>`. The planner API (`plannerApi`) reads them back.
 */
export class D1ReferenceLedger implements ReferenceLedger {
	readonly #db: D1Database;
	readonly #bucket: SnapshotBucket;
	readonly #now: () => number;
	readonly #newId: () => string;

	/** @param deps `now` defaults to `Date.now` and `newId` to `crypto.randomUUID`; tests fix them. */
	constructor(deps: {
		db: D1Database;
		bucket: SnapshotBucket;
		now?: () => number;
		newId?: () => string;
	}) {
		this.#db = deps.db;
		this.#bucket = deps.bucket;
		this.#now = deps.now ?? Date.now;
		this.#newId = deps.newId ?? (() => crypto.randomUUID());
	}

	/**
	 * Stores `snapshot` on `repo`#`issueNumber` (see {@link ReferenceLedger.add}).
	 *
	 * The original is written before the row, so the planner never lists a material whose original is missing.
	 *
	 * @throws If D1 or R2 fails. A failure after the original was written leaves it unlisted in the bucket.
	 */
	async add(
		issue: { repo: string; issueNumber: number },
		snapshot: ReferenceSnapshot,
	): Promise<StoredReference> {
		const existing = await this.#db
			.prepare(
				`SELECT id, snapshot_key FROM issue_references
				WHERE repo = ?1 COLLATE NOCASE AND issue_number = ?2 AND url = ?3`,
			)
			.bind(issue.repo, issue.issueNumber, snapshot.url)
			.first<{ id: string; snapshot_key: string }>();
		const id = existing?.id ?? this.#newId();
		const key = existing?.snapshot_key ?? `references/${id}`;
		await this.#bucket.put(key, snapshot.body, {
			httpMetadata: { contentType: snapshot.contentType },
		});
		if (existing !== null) {
			await this.#db
				.prepare(
					"UPDATE issue_references SET title = ?2, content_type = ?3, created_at = ?4 WHERE id = ?1",
				)
				.bind(id, snapshot.title, snapshot.contentType, this.#now())
				.run();
			return { id, title: snapshot.title, url: snapshot.url, refreshed: true };
		}
		// The position is computed in the INSERT itself so that two materials added at once cannot both take it.
		await this.#db
			.prepare(
				`INSERT INTO issue_references
				(id, repo, issue_number, position, title, url, content_type, snapshot_key, created_at)
				SELECT ?1, ?2, ?3, COALESCE(MAX(position) + 1, 0), ?4, ?5, ?6, ?7, ?8
				FROM issue_references WHERE repo = ?2 COLLATE NOCASE AND issue_number = ?3`,
			)
			.bind(
				id,
				issue.repo,
				issue.issueNumber,
				snapshot.title,
				snapshot.url,
				snapshot.contentType,
				key,
				this.#now(),
			)
			.run();
		return { id, title: snapshot.title, url: snapshot.url, refreshed: false };
	}

	/**
	 * Lists the materials of `repo`#`issueNumber` (see {@link ReferenceLedger.list}).
	 *
	 * @throws If D1 fails.
	 */
	async list(issue: {
		repo: string;
		issueNumber: number;
	}): Promise<ListedReference[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT id, title, url FROM issue_references
				WHERE repo = ?1 COLLATE NOCASE AND issue_number = ?2
				ORDER BY position`,
			)
			.bind(issue.repo, issue.issueNumber)
			.all<ListedReference>();
		return results.map(({ id, title, url }) => ({ id, title, url }));
	}

	/**
	 * Removes the material of `repo`#`issueNumber` registered under `url` (see {@link ReferenceLedger.remove}).
	 *
	 * The row is deleted before the original, so the planner never lists a material whose original is missing.
	 * The other materials keep their positions, so the planner's order (and its prompt cache) is not shuffled.
	 *
	 * @throws If D1 fails; nothing is removed then. A failure to delete the original is only logged: the
	 *   material is already out of the planner's list, and throwing would tell the user it is still there.
	 */
	async remove(
		issue: { repo: string; issueNumber: number },
		url: string,
	): Promise<ListedReference | null> {
		// add keeps one row per URL, but the table does not enforce it, so every matching row goes.
		const { results } = await this.#db
			.prepare(
				`DELETE FROM issue_references
				WHERE repo = ?1 COLLATE NOCASE AND issue_number = ?2 AND url = ?3
				RETURNING id, title, url, snapshot_key`,
			)
			.bind(issue.repo, issue.issueNumber, url)
			.all<ListedReference & { snapshot_key: string }>();
		const [removed] = results;
		if (removed === undefined) {
			return null;
		}
		const keys = results.map((row) => row.snapshot_key);
		try {
			await this.#bucket.delete(keys);
		} catch (error) {
			console.error(
				`reference ${removed.id} was removed but its original (${keys.join(", ")}) is left in SNAPSHOTS`,
				error,
			);
		}
		return { id: removed.id, title: removed.title, url: removed.url };
	}
}
