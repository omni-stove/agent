import type { ChatUser } from "../types";

/** A document a writer created, as it is linked in the thread. */
export interface CreatedDocument {
	/** The title the document was created with. */
	title: string;
	/** The URL that opens the document in the browser. */
	url: string;
}

/** A Google file a writer created, with whom it was shared. */
export interface CreatedGoogleFile extends CreatedDocument {
	/** The Workspace domain whose members can open it through its link, or `null` when it is shared with no one. */
	sharedDomain: string | null;
}

/**
 * Where a document the agent writes was asked for, written into it as one line that says the agent created (or
 * appended to) it, who asked and the thread.
 */
export interface DocumentOrigin {
	/**
	 * The name the requester goes by, or `null` when it is not known; the writer then names them by what it knows
	 * of them (their linked Google account, or their chat platform and ID).
	 */
	requesterName: string | null;
	/** The permalink of the thread it was asked in, or `null` when the thread has none. */
	threadUrl: string | null;
}

/** Creates Notion pages with the integration's token. */
export interface NotionPageWriter {
	/**
	 * Creates a page titled `title` under the page or database `parentUrl` links to, with `markdown` as its
	 * content after the line of `origin`.
	 *
	 * @param requester The user who asked for the page.
	 * @throws {DocumentWriteError} When the page cannot be created, with a reason for the thread: a link that
	 *   is not a Notion page, a parent not shared with the integration, or Notion refusing or failing.
	 */
	create(
		input: { parentUrl: string; title: string; markdown: string },
		requester: ChatUser,
		origin: DocumentOrigin,
	): Promise<CreatedDocument>;
}

/** Appends to existing Notion pages with the integration's token, never changing or removing what is there. */
export interface NotionPageAppender {
	/**
	 * Adds the line of `origin` and `markdown` after the last block of the page `pageUrl` links to.
	 *
	 * @param requester The user who asked for the addition.
	 * @returns The page's title and link.
	 * @throws {DocumentWriteError} When nothing or only part could be added, with a reason for the thread: a link
	 *   that is not a Notion page, a page not shared with the integration or in the trash, or Notion refusing or
	 *   failing.
	 */
	append(
		input: { pageUrl: string; markdown: string },
		requester: ChatUser,
		origin: DocumentOrigin,
	): Promise<CreatedDocument>;
}

/** Creates Google Docs, Sheets and Slides files in the requester's own Drive with their access token, shared with their organization. */
export interface GoogleFileWriter {
	/**
	 * Creates a Google Docs file titled `title` with `markdown` as its content after the line of `origin`.
	 *
	 * @throws {DocumentWriteError} When `requester` has not linked a Google account, has not granted the scope
	 *   to create files, or Google refuses or fails, with a reason for the thread.
	 */
	createDocument(
		input: { title: string; markdown: string },
		requester: ChatUser,
		origin: DocumentOrigin,
	): Promise<CreatedGoogleFile>;

	/**
	 * Creates a Google Sheets file titled `title` with one sheet per `sheets` entry, in order, each holding
	 * `rows` from its top-left cell, with the line of `origin` as the file's Drive description.
	 *
	 * @throws {DocumentWriteError} As {@link createDocument}.
	 */
	createSpreadsheet(
		input: { title: string; sheets: { title: string; rows: string[][] }[] },
		requester: ChatUser,
		origin: DocumentOrigin,
	): Promise<CreatedGoogleFile>;

	/**
	 * Creates a Google Slides file titled `title` with one slide per `slides` entry, in order, each with its
	 * title and body text, with the line of `origin` as the file's Drive description.
	 *
	 * @throws {DocumentWriteError} As {@link createDocument}.
	 */
	createPresentation(
		input: { title: string; slides: { title: string; body: string }[] },
		requester: ChatUser,
		origin: DocumentOrigin,
	): Promise<CreatedGoogleFile>;
}

/** Appends to existing Google Docs files with the requester's access token, never changing or removing what is there. */
export interface GoogleDocAppender {
	/**
	 * Adds the line of `origin` and `markdown` at the end of the Google Docs file `documentUrl` links to.
	 *
	 * @returns The document's title and link.
	 * @throws {DocumentWriteError} When nothing could be added: `requester` has not linked a Google account or has
	 *   not granted the scope to edit documents, the link is not a Google Docs file they can edit, or Google
	 *   refuses or fails, with a reason for the thread.
	 */
	appendDocument(
		input: { documentUrl: string; markdown: string },
		requester: ChatUser,
		origin: DocumentOrigin,
	): Promise<CreatedDocument>;
}

/**
 * A document that cannot be created, with a Japanese message that can be returned to the conversation model
 * and shown to the user as is.
 */
export class DocumentWriteError extends Error {
	override readonly name = "DocumentWriteError";
}
