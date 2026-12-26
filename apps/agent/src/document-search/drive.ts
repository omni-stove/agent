import { classifyGoogleFailure, errorReason } from "../google/api";
import type { Locale } from "../i18n/locale";
import { referenceWords } from "../references/messages";
import { ReferenceReadError } from "../references/types";

const DRIVE_FILES_API = "https://www.googleapis.com/drive/v3/files";

/** Drive's MIME types this module tells apart. */
export const DRIVE_MIME = {
	document: "application/vnd.google-apps.document",
	spreadsheet: "application/vnd.google-apps.spreadsheet",
	folder: "application/vnd.google-apps.folder",
	shortcut: "application/vnd.google-apps.shortcut",
} as const;

/** A folder as Drive's `files.get` gives it. */
export interface DriveFolder {
	id: string;
	name: string;
	/** The shared drive it is in; `null` in someone's My Drive. */
	driveId: string | null;
}

/** A file `files.list` found. */
export interface DriveHit {
	id: string;
	name: string;
	mimeType: string;
	/** RFC 3339, as Drive gives it. */
	modifiedTime: string;
	/** The folders it is directly in; empty when the searcher cannot see any of them. */
	parents: string[];
	driveId: string | null;
}

/** Where `files.list` looks: one shared drive, or what the user can reach outside shared drives. */
export type DriveCorpus = { drive: string } | "user";

/**
 * What a folder lookup tells: the folder, `not_folder` when the ID names a file of another kind, or `hidden` when the
 * user cannot see it, it does not exist or it is in the trash (Drive answers the first two alike).
 */
export type FolderLookup =
	| { kind: "folder"; folder: DriveFolder }
	| { kind: "not_folder" }
	| { kind: "hidden" };

/**
 * The calls to Drive's `files` API that the folder search makes, with one user's access token.
 *
 * Every failure but a file the user cannot see is thrown as a {@link ReferenceReadError} whose reason, in
 * `locale`, can be posted as is.
 */
export class DriveFiles {
	readonly #token: string;
	readonly #fetch: typeof fetch;
	readonly #locale: Locale;

	/** @param deps `token` is the user's access token; `fetch` is the global one in production, a fake Drive in tests. */
	constructor(deps: { token: string; fetch: typeof fetch; locale: Locale }) {
		this.#token = deps.token;
		this.#fetch = deps.fetch;
		this.#locale = deps.locale;
	}

	/** Looks up the folder `id`, a shared drive's ID included, whose root Drive gives as a folder. */
	async folder(id: string): Promise<FolderLookup> {
		const file = await this.#get<{
			id: string;
			name: string;
			mimeType: string;
			driveId?: string;
			trashed?: boolean;
		}>(id, "id,name,mimeType,driveId,trashed");
		if (file === null || file.trashed === true) {
			return { kind: "hidden" };
		}
		if (file.mimeType !== DRIVE_MIME.folder) {
			return { kind: "not_folder" };
		}
		return {
			kind: "folder",
			folder: { id: file.id, name: file.name, driveId: file.driveId ?? null },
		};
	}

	/** Returns the folders `id` is directly in, or `null` when the user cannot see it. */
	async parents(id: string): Promise<string[] | null> {
		const file = await this.#get<{ parents?: string[] }>(id, "parents");
		return file === null ? null : (file.parents ?? []);
	}

	/**
	 * Returns a page of the files in `corpus` whose content or name has every one of `terms`, leaving out what is in
	 * the trash, folders and shortcuts, since a shortcut's target may be anywhere.
	 */
	async search(
		terms: readonly string[],
		corpus: DriveCorpus,
		pageSize: number,
		pageToken?: string,
	): Promise<{ files: DriveHit[]; nextPageToken: string | null }> {
		const params = new URLSearchParams({
			q: [
				...terms.map((term) => `fullText contains ${quote(term)}`),
				"trashed = false",
				`mimeType != '${DRIVE_MIME.folder}'`,
				`mimeType != '${DRIVE_MIME.shortcut}'`,
			].join(" and "),
			fields:
				"nextPageToken,files(id,name,mimeType,modifiedTime,parents,driveId)",
			pageSize: String(pageSize),
			supportsAllDrives: "true",
			includeItemsFromAllDrives: "true",
		});
		if (corpus === "user") {
			params.set("corpora", "user");
		} else {
			params.set("corpora", "drive");
			params.set("driveId", corpus.drive);
		}
		if (pageToken !== undefined) {
			params.set("pageToken", pageToken);
		}
		let response = await this.#call(`${DRIVE_FILES_API}?${params}`);
		if (response === null && corpus !== "user") {
			// A shared drive the user is not a member of answers 404 to files.list, even when a folder in it was shared with
			// them, so it is searched again among everything they can reach and the hits are placed by their parents.
			params.set("corpora", "allDrives");
			params.delete("driveId");
			response = await this.#call(`${DRIVE_FILES_API}?${params}`);
		}
		if (response === null) {
			return { files: [], nextPageToken: null };
		}
		const body = await this.#json<{
			files?: {
				id?: string;
				name?: string;
				mimeType?: string;
				modifiedTime?: string;
				parents?: string[];
				driveId?: string;
			}[];
			nextPageToken?: string;
		}>(response);
		return {
			files: (body.files ?? []).flatMap((file) =>
				typeof file.id === "string"
					? [
							{
								id: file.id,
								name: file.name ?? "",
								mimeType: file.mimeType ?? "",
								modifiedTime: file.modifiedTime ?? "",
								parents: file.parents ?? [],
								driveId: file.driveId ?? null,
							},
						]
					: [],
			),
			nextPageToken: body.nextPageToken ?? null,
		};
	}

	async #get<T>(id: string, fields: string): Promise<T | null> {
		const response = await this.#call(
			`${DRIVE_FILES_API}/${encodeURIComponent(id)}?${new URLSearchParams({
				supportsAllDrives: "true",
				fields,
			})}`,
		);
		return response === null ? null : this.#json<T>(response);
	}

	/** Calls Drive; `null` when it answers that the user cannot see the file or there is none. */
	async #call(url: string): Promise<Response | null> {
		const words = referenceWords(this.#locale);
		const method = new URL(url).pathname.endsWith("/files")
			? "drive.files.list"
			: "drive.files.get";
		let response: Response;
		try {
			response = await this.#fetch(url, {
				headers: { Authorization: `Bearer ${this.#token}` },
			});
		} catch (error) {
			console.error(`Google ${method} could not be called`, error);
			throw new ReferenceReadError(words.unreachable("Google"));
		}
		if (response.ok) {
			return response;
		}
		const reason = await errorReason(response);
		const failure = classifyGoogleFailure(response.status, reason);
		// Drive also answers `insufficientPermissions` for a file the user may not open, and drive.readonly is required
		// when Google is linked, so it is taken as a file the user cannot see, as the Google reader does.
		if (failure === "forbiddenOrMissing" || failure === "insufficientScope") {
			return null;
		}
		console.warn(
			`Google ${method} failed: ${response.status} ${reason ?? ""}`.trim(),
		);
		switch (failure) {
			case "rateLimited":
				throw new ReferenceReadError(words.rateLimited("Google"));
			case "apiDisabled":
				throw new ReferenceReadError(words.google.apiDisabled);
			case "unauthorized":
				throw new ReferenceReadError(words.google.unauthorized);
			default:
				throw new ReferenceReadError(
					words.google.failed(response.status, reason),
				);
		}
	}

	async #json<T>(response: Response): Promise<T> {
		try {
			return (await response.json()) as T;
		} catch {
			console.error("Google Drive answered without JSON");
			throw new ReferenceReadError(
				referenceWords(this.#locale).noAnswer("Google", response.status),
			);
		}
	}
}

/** Quotes `text` as a string literal of Drive's query language. */
function quote(text: string): string {
	return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}
