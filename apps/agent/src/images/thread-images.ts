import type { SqlRun, SqlValue } from "../agents/thread-schema";
import type { ThreadFile } from "../types";
import { type ImageUse, isImageUse } from "./purposes";
import { REFERENCE_TYPES } from "./references";

/** An image posted to the thread, which `generate_image` takes as a reference by its `id`. */
export interface ThreadImage {
	id: number;
	file: ThreadFile;
	/** The use it was drawn for; `null` for one a user posted. */
	use: ImageUse | null;
	/** What was drawn; `null` for one a user posted. */
	caption: string | null;
}

/** The images posted to the thread, by its users and by `generate_image`, in its `thread_images` table. */
export class ThreadImageStore {
	readonly #run: SqlRun;
	readonly #now: () => number;

	/**
	 * @param run Executes one statement on a database migrated by `migrateThreadSchema`; see {@link SqlRun}.
	 * @param now Unix epoch milliseconds; defaults to `Date.now`.
	 */
	constructor(run: SqlRun, now: () => number = Date.now) {
		this.#run = run;
		this.#now = now;
	}

	/**
	 * Records the files of `files` whose type can be a reference (`REFERENCE_TYPES`); those already recorded, and
	 * the rest, are skipped.
	 *
	 * @param drawn What `generate_image` drew; left out for files a user posted.
	 * @returns The numbers of the files that can be a reference, in their order, those already recorded included.
	 */
	add(
		files: readonly ThreadFile[],
		drawn?: { use: ImageUse; caption: string },
	): number[] {
		const ids: number[] = [];
		for (const file of files) {
			if (file.mimeType === null || !REFERENCE_TYPES.includes(file.mimeType)) {
				continue;
			}
			this.#run(
				`INSERT OR IGNORE INTO thread_images (name, mime_type, size, url, file_id, message_id, image_use, caption, at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				file.name,
				file.mimeType,
				file.size,
				file.url,
				file.fileId ?? "",
				file.messageId ?? null,
				drawn?.use ?? null,
				drawn?.caption ?? null,
				this.#now(),
			);
			const id = this.#idOf(file);
			if (id !== null) {
				ids.push(id);
			}
		}
		return ids;
	}

	/** Returns the numbers of those of `files` that are recorded, in their order. */
	idsOf(files: readonly ThreadFile[]): number[] {
		return files.flatMap((file) => this.#idOf(file) ?? []);
	}

	#idOf(file: ThreadFile): number | null {
		const [row] = this.#run(
			"SELECT id FROM thread_images WHERE url = ? AND file_id = ?",
			file.url,
			file.fileId ?? "",
		);
		return row === undefined ? null : Number(row.id);
	}

	find(id: number): ThreadImage | null {
		const [row] = this.#run("SELECT * FROM thread_images WHERE id = ?", id);
		return row === undefined ? null : toImage(row);
	}

	/** Returns the thread's latest `limit` images, oldest first. */
	recent(limit: number): ThreadImage[] {
		return this.#run(
			"SELECT * FROM (SELECT * FROM thread_images ORDER BY id DESC LIMIT ?) ORDER BY id",
			limit,
		).map(toImage);
	}
}

function toImage(row: Record<string, SqlValue>): ThreadImage {
	const use = row.image_use === null ? null : String(row.image_use);
	return {
		id: Number(row.id),
		file: {
			name: String(row.name),
			mimeType: String(row.mime_type),
			size: row.size === null ? null : Number(row.size),
			url: String(row.url),
			...(row.file_id === "" ? {} : { fileId: String(row.file_id) }),
			...(row.message_id === null ? {} : { messageId: String(row.message_id) }),
		},
		use: use !== null && isImageUse(use) ? use : null,
		caption: row.caption === null ? null : String(row.caption),
	};
}
