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

/** Creates Notion pages with the integration's token. */
export interface NotionPageWriter {
	/**
	 * Creates a page titled `title` under the page or database `parentUrl` links to, with `markdown` as its
	 * content.
	 *
	 * @param requester The user who asked for the page.
	 * @throws {DocumentWriteError} When the page cannot be created, with a reason for the thread: a link that
	 *   is not a Notion page, a parent not shared with the integration, or Notion refusing or failing.
	 */
	create(
		input: { parentUrl: string; title: string; markdown: string },
		requester: ChatUser,
	): Promise<CreatedDocument>;
}

/** Creates Google Docs, Sheets and Slides files in the requester's own Drive with their access token, shared with their organization. */
export interface GoogleFileWriter {
	/**
	 * Creates a Google Docs file titled `title` with `markdown` as its content.
	 *
	 * @throws {DocumentWriteError} When `requester` has not linked a Google account, has not granted the scope
	 *   to create files, or Google refuses or fails, with a reason for the thread.
	 */
	createDocument(
		input: { title: string; markdown: string },
		requester: ChatUser,
	): Promise<CreatedGoogleFile>;

	/**
	 * Creates a Google Sheets file titled `title` with one sheet per `sheets` entry, in order, each holding
	 * `rows` from its top-left cell.
	 *
	 * @throws {DocumentWriteError} As {@link createDocument}.
	 */
	createSpreadsheet(
		input: { title: string; sheets: { title: string; rows: string[][] }[] },
		requester: ChatUser,
	): Promise<CreatedGoogleFile>;

	/**
	 * Creates a Google Slides file titled `title` with one slide per `slides` entry, in order, each with its
	 * title and body text.
	 *
	 * @throws {DocumentWriteError} As {@link createDocument}.
	 */
	createPresentation(
		input: { title: string; slides: { title: string; body: string }[] },
		requester: ChatUser,
	): Promise<CreatedGoogleFile>;
}

/**
 * A document that cannot be created, with a Japanese message that can be returned to the conversation model
 * and shown to the user as is.
 */
export class DocumentWriteError extends Error {
	override readonly name = "DocumentWriteError";
}
