import type { ChatUser, Env, Platform } from "../types";

/** A Google Drive folder an admin registered for documents to be searched in. */
export interface DocumentFolder {
	/** The Drive ID of the folder, or of the shared drive when its root was registered. */
	folderId: string;
	/** The folder's name as Drive gave it when it was registered. */
	name: string;
	/** The shared drive the folder is in; `null` for a folder in someone's My Drive. */
	driveId: string | null;
	/** The platform's user ID of the admin who registered it. */
	addedBy: string;
	/** Unix epoch milliseconds. */
	createdAt: number;
}

/** The folders registered on one platform. Get the Worker's with {@link documentFoldersFor}. */
export interface DocumentFolderStore {
	/** Returns every folder registered, oldest first. */
	list(): Promise<DocumentFolder[]>;
	/**
	 * Registers a folder.
	 *
	 * @param max How many folders may be registered, this one included.
	 * @returns The folder, or `null`, with nothing changed, when it is registered already or `max` are.
	 */
	add(
		folder: Pick<DocumentFolder, "folderId" | "name" | "driveId">,
		by: ChatUser,
		max: number,
	): Promise<DocumentFolder | null>;
	/** Unregisters the folder `folderId`. @returns What it was, or `null` when it is not registered. */
	remove(folderId: string): Promise<DocumentFolder | null>;
}

interface FolderRow {
	folder_id: string;
	name: string;
	drive_id: string | null;
	added_by: string;
	created_at: number;
}

const COLUMNS = "folder_id, name, drive_id, added_by, created_at";

/** {@link DocumentFolderStore} over D1's `document_folders` (migrations/0041_document_folders.sql). */
export class D1DocumentFolderStore implements DocumentFolderStore {
	readonly #db: D1Database;
	readonly #platform: Platform;
	readonly #now: () => number;

	/** @param now Unix epoch milliseconds; defaults to `Date.now`. */
	constructor(
		db: D1Database,
		platform: Platform,
		now: () => number = Date.now,
	) {
		this.#db = db;
		this.#platform = platform;
		this.#now = now;
	}

	async list(): Promise<DocumentFolder[]> {
		const { results } = await this.#db
			.prepare(
				`SELECT ${COLUMNS} FROM document_folders WHERE platform = ? ORDER BY created_at, folder_id`,
			)
			.bind(this.#platform)
			.all<FolderRow>();
		return results.map(toFolder);
	}

	async add(
		folder: Pick<DocumentFolder, "folderId" | "name" | "driveId">,
		by: ChatUser,
		max: number,
	): Promise<DocumentFolder | null> {
		// The count is checked in the insert itself, so that two admins registering at once do not pass the limit.
		const { results } = await this.#db
			.prepare(
				`INSERT INTO document_folders (platform, folder_id, name, drive_id, added_by, created_at)
				SELECT ?1, ?2, ?3, ?4, ?5, ?6
				WHERE (SELECT COUNT(*) FROM document_folders WHERE platform = ?1) < ?7
				ON CONFLICT (platform, folder_id) DO NOTHING
				RETURNING ${COLUMNS}`,
			)
			.bind(
				this.#platform,
				folder.folderId,
				folder.name,
				folder.driveId,
				by.userId,
				this.#now(),
				max,
			)
			.all<FolderRow>();
		const row = results[0];
		return row === undefined ? null : toFolder(row);
	}

	async remove(folderId: string): Promise<DocumentFolder | null> {
		const { results } = await this.#db
			.prepare(
				`DELETE FROM document_folders WHERE platform = ? AND folder_id = ? RETURNING ${COLUMNS}`,
			)
			.bind(this.#platform, folderId)
			.all<FolderRow>();
		const row = results[0];
		return row === undefined ? null : toFolder(row);
	}
}

/** Returns the {@link DocumentFolderStore} of `platform` over the Worker's D1. */
export function documentFoldersFor(
	env: Pick<Env, "DB">,
	platform: Platform,
	now?: () => number,
): DocumentFolderStore {
	return new D1DocumentFolderStore(env.DB, platform, now);
}

function toFolder(row: FolderRow): DocumentFolder {
	return {
		folderId: row.folder_id,
		name: row.name,
		driveId: row.drive_id,
		addedBy: row.added_by,
		createdAt: row.created_at,
	};
}
