import type { ChatUser } from "../types";

/** A material read in full, as it is stored for the planner. */
export interface ReferenceSnapshot {
	/** A short title for the planner's list, in the thread's language (e.g. `Slack #dev thread: Checkout…`). */
	title: string;
	/** The URL the material was read from, as given. */
	url: string;
	/** The MIME type of `body`. */
	contentType: string;
	/**
	 * The original, unsummarized: text as a string, or the bytes of a binary original (a PDF or an image) as
	 * they were downloaded.
	 */
	body: string | Uint8Array;
}

/** Reads a material in full with the permissions of the user who asked for it. */
export interface ReferenceReader {
	/**
	 * @throws {ReferenceReadError} When the material cannot be read, with a reason for the thread: an unsupported
	 *   URL, a material `requester` cannot read, or the source failing.
	 */
	read(url: string, requester: ChatUser): Promise<ReferenceSnapshot>;
}

/**
 * A reader for one source. `SourceReferenceReader` gives a URL to the first of its sources that
 * {@link SourceReader.handles} it.
 */
export interface SourceReader extends ReferenceReader {
	/** What the source can read, in the thread's language, for the message refusing other URLs (e.g. `Slack threads`). */
	readonly sourceName: string;
	/** Returns whether `url` belongs to this source. A URL it handles but cannot read is refused by `read`. */
	handles(url: URL): boolean;
}

/**
 * The Google access tokens of the users who linked their Google account, shared by the Google reader and the
 * OAuth linking that stores the refresh tokens.
 */
export interface GoogleAccessTokens {
	/**
	 * Returns an access token for `user`, refreshing it when needed.
	 *
	 * @returns `null` when `user` has not linked a Google account.
	 * @throws {ReferenceReadError} When the linked account's token cannot be refreshed (revoked, expired, or
	 *   Google failing), with a reason for the thread.
	 */
	accessToken(user: ChatUser): Promise<string | null>;
}

/** A material registered on a parent issue, as returned by {@link ReferenceLedger.add}. */
export interface StoredReference {
	/** The ID in `issue_references`, also the path segment of its download URL. */
	id: string;
	title: string;
	url: string;
	/** `true` when the same URL was already registered on the issue and its original was replaced. */
	refreshed: boolean;
}

/** The parent issues' materials that the planner reads (`issue_references` and the `SNAPSHOTS` bucket). */
export interface ReferenceLedger {
	/**
	 * Stores `snapshot` as a material of `repo`#`issueNumber`. A URL already registered on the issue keeps its
	 * place in the planner's order and gets the new original; a new URL is appended.
	 */
	add(
		issue: { repo: string; issueNumber: number },
		snapshot: ReferenceSnapshot,
	): Promise<StoredReference>;
	/** Returns the materials of `repo`#`issueNumber` in the order the planner reads them (the order registered). */
	list(issue: {
		repo: string;
		issueNumber: number;
	}): Promise<ListedReference[]>;
	/**
	 * Removes the material registered on `repo`#`issueNumber` under `url` (compared as registered), with its
	 * original, so the planner no longer reads it from its next run.
	 *
	 * @returns The removed material, or `null` when no material of the issue has that URL.
	 */
	remove(
		issue: { repo: string; issueNumber: number },
		url: string,
	): Promise<ListedReference | null>;
}

/** A material of a parent issue, as returned by {@link ReferenceLedger.list} and {@link ReferenceLedger.remove}. */
export interface ListedReference {
	/** The ID in `issue_references`. */
	id: string;
	title: string;
	/** The URL the material was read from, as registered. */
	url: string;
}

/**
 * A material that cannot be read, with a message in the thread's language that can be returned to the
 * conversation model and shown to the user as is.
 */
export class ReferenceReadError extends Error {
	override readonly name = "ReferenceReadError";
}
