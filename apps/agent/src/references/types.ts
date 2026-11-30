import type { ChatUser } from "../types";

/** A material read in full, as it is stored for the planner. */
export interface ReferenceSnapshot {
	/** A short title for the planner's list (e.g. `Slack #dev のスレッド: 決済の…`). */
	title: string;
	/** The URL the material was read from, as given. */
	url: string;
	/** The MIME type of `body`. */
	contentType: string;
	/** The original, unsummarized. */
	body: string;
}

/** Reads a material in full with the permissions of the user who asked for it. */
export interface ReferenceReader {
	/**
	 * @throws {ReferenceReadError} When the material cannot be read, with a reason for the thread: an unsupported
	 *   URL, a material `requester` cannot read, or the source failing.
	 */
	read(url: string, requester: ChatUser): Promise<ReferenceSnapshot>;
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
}

/**
 * A material that cannot be read, with a Japanese message that can be returned to the conversation model and
 * shown to the user as is.
 */
export class ReferenceReadError extends Error {
	override readonly name = "ReferenceReadError";
}
