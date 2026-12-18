import {
	type MarkdownBlock,
	type MarkdownInline,
	type MarkdownListItem,
	type MarkdownTableAlignment,
	parseMarkdown,
} from "../documents/markdown";
import {
	type DocumentWrite,
	originBlock,
	originText,
	requesterLabel,
} from "../documents/origin";
import {
	type AppendRowsOutcome,
	type CreatedDocument,
	type CreatedGoogleFile,
	type DocumentOrigin,
	DocumentWriteError,
	type GoogleDocAppender,
	type GoogleFileWriter,
	type GoogleSheetAppender,
} from "../documents/types";
import type { LocaleSource } from "../i18n/locale";
import type { GoogleAccessTokens } from "../references/types";
import type { ChatUser, Env } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import {
	type GoogleCredentialsDeps,
	googleAccessTokensFor,
} from "./credentials";
import {
	appendRequests,
	DOCUMENT_FIELDS,
	type DocumentShape,
	documentEnd,
} from "./docs-append";
import {
	appendRowsRequest,
	chooseSheet,
	findHeader,
	gridSheets,
	HEADER_FIELDS,
	HEADER_ROWS,
	type HeaderRowShape,
	layOutRow,
	SPREADSHEET_FIELDS,
	type SpreadsheetShape,
} from "./sheets-append";
import { type GoogleWriterWords, googleWriterWords } from "./writer-messages";

const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3/files";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const SLIDES_API = "https://slides.googleapis.com/v1/presentations";
const DOCS_API = "https://docs.googleapis.com/v1/documents";

const DOCUMENT_MIME = "application/vnd.google-apps.document";

// A new sheet has 1000 rows and 26 columns, and a values update outside its grid is refused rather than
// growing it, so the grid is sized to the rows when the sheet is created.
const DEFAULT_ROWS = 1000;
const DEFAULT_COLUMNS = 26;

// Personal Google accounts have no organization to share with, and Drive refuses a domain permission for these.
const CONSUMER_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

const LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const CELL_STYLE = "border:1px solid #000;padding:4px";

// `/d/e/<token>` is a file published to the web, whose token is not its ID.
const FILE_PATHS = {
	document: /^\/document\/d\/(?!e\/)([A-Za-z0-9_-]+)/,
	spreadsheets: /^\/spreadsheets\/d\/(?!e\/)([A-Za-z0-9_-]+)/,
};
const DOCS_FILE_PATH = /^\/(document|spreadsheets|presentation)\/d\//;
const DRIVE_FILE_PATH = /^\/file\/d\/([A-Za-z0-9_-]+)/;
const FILE_ID = /^[A-Za-z0-9_-]+$/;

/** The Google API a call goes to, for the messages that name it and for the logs. */
type GoogleApi = "Drive API" | "Sheets API" | "Slides API" | "Docs API";

/**
 * What a call is part of, for the reason of a failure: creating a file, adding to an existing document, or, for adding
 * rows to a spreadsheet, reading it first or the write itself.
 */
type WriteAction = "create" | "append" | "readSheet" | "appendRows";

/** Drive's `files.create` with `fields=id,name,webViewLink`. */
interface CreatedDriveFile {
	id?: string;
	name?: string;
	webViewLink?: string;
}

/** A {@link DocumentOrigin} with the name its line gives the requester. */
interface Named {
	origin: DocumentOrigin;
	label: string;
	/** The linked account's address if it was read to name them: `null` when Google did not tell it. */
	email: string | null | undefined;
}

/** Drive's `about.get` with `fields=user(emailAddress)`. */
interface DriveAbout {
	user?: { emailAddress?: string };
}

/** Sheets' `spreadsheets.create`, as far as it is read here. */
interface CreatedSpreadsheet {
	spreadsheetId?: string;
	spreadsheetUrl?: string;
	properties?: { title?: string };
	sheets?: { properties?: { title?: string } }[];
}

/** Slides' `presentations.create`, as far as it is read here. */
interface CreatedPresentation {
	presentationId?: string;
	title?: string;
	slides?: { objectId?: string }[];
}

/**
 * Creates Google Docs, Sheets and Slides files at the top of the requester's My Drive, with the access token of
 * the Google account they linked.
 *
 * - Docs: the Markdown is turned into HTML ({@link markdownToHtml}) and uploaded to Drive's `files.create`, which
 *   converts it to a Google Docs file.
 * - Sheets: `spreadsheets.create` with one sheet per entry, then `values.batchUpdate` (`USER_ENTERED`, so
 *   numbers, dates and formulas are read as if typed) with each sheet's rows.
 * - Slides: `presentations.create`, then one `batchUpdate` that removes the blank first slide and adds a
 *   `TITLE_AND_BODY` slide per entry with its title and body.
 *
 * Each file is then shared as reader with anyone in the linked account's Google Workspace domain who has the
 * link, without being listed in their search, because the thread the link is posted to is already open to them.
 *
 * Who asked and the thread ({@link DocumentOrigin}) go into the body of a Docs file as its first line, and into the
 * Drive description of a Sheets or Slides file, whose body has no place for a line.
 *
 * It also adds to the end of an existing Google Docs file the user can edit, with the Docs API's `batchUpdate`
 * ({@link appendRequests}), leaving what is there as it is.
 *
 * And it adds rows to an existing Google Sheets file the user can edit, under the columns of its header
 * ({@link appendRowsRequest}).
 *
 * Needs the OAuth scopes `drive.file` (creating), `documents` and `spreadsheets` (adding) on the linked account, and the Drive,
 * Sheets, Slides and Docs APIs enabled on the Google Cloud project.
 *
 * @feature google_file
 */
export class GoogleDriveFileWriter
	implements GoogleFileWriter, GoogleDocAppender, GoogleSheetAppender
{
	readonly #tokens: GoogleAccessTokens;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `fetch` defaults to the global one; tests pass a fake Google API. `locale` is the language of the
	 *   reasons it throws.
	 */
	constructor(deps: {
		tokens: GoogleAccessTokens;
		fetch?: typeof fetch;
		locale: LocaleSource;
	}) {
		this.#tokens = deps.tokens;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale;
	}

	#words(): GoogleWriterWords {
		return googleWriterWords(this.#locale());
	}

	/**
	 * Creates a Google Docs file titled `title` from `markdown`, after the line of `origin` when given.
	 *
	 * @param origin Left out only by tests of the content itself; every caller of {@link GoogleFileWriter} passes
	 *   it. Without its requester's name, the linked account's address names them.
	 * @throws {DocumentWriteError} When `requester` has not linked a Google account, has not granted
	 *   `drive.file`, or Google refuses or fails, with a reason for the thread.
	 * @throws {ReferenceReadError} When the linked account's access token cannot be had.
	 */
	async createDocument(
		input: { title: string; markdown: string },
		requester: ChatUser,
		origin?: DocumentOrigin,
	): Promise<CreatedGoogleFile> {
		const token = await this.#token(requester);
		const named =
			origin === undefined
				? undefined
				: await this.#named(origin, requester, token);
		const boundary = multipartBoundary();
		const metadata = JSON.stringify({
			name: input.title,
			mimeType: DOCUMENT_MIME,
		});
		// Drive converts uploaded HTML itself, which keeps creating within `drive.file`.
		const html = htmlDocument(
			[
				...(named === undefined ? [] : [this.#originBlock("created", named)]),
				...parseMarkdown(input.markdown),
			],
			input.title,
		);
		const body = [
			`--${boundary}`,
			"Content-Type: application/json; charset=UTF-8",
			"",
			metadata,
			`--${boundary}`,
			"Content-Type: text/html; charset=UTF-8",
			"",
			html,
			`--${boundary}--`,
			"",
		].join("\r\n");
		const file = await this.#call<CreatedDriveFile>(
			"Drive API",
			`${DRIVE_UPLOAD_API}?${new URLSearchParams({
				uploadType: "multipart",
				fields: "id,name,webViewLink",
			})}`,
			token,
			body,
			{ contentType: `multipart/related; boundary=${boundary}` },
		);
		const id = requireId(file.id, "Drive API", this.#words());
		return {
			title: file.name ?? input.title,
			url:
				file.webViewLink ??
				`https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`,
			sharedDomain: await this.#shareWithOrganization(id, token, named?.email),
		};
	}

	/**
	 * Creates a Google Sheets file titled `title` with one sheet per `sheets` entry, in order, each holding
	 * `rows` from A1. Without entries the file has Google's one empty sheet. The line of `origin`, when given,
	 * becomes the file's Drive description; a description Drive refuses is logged and the file kept without it.
	 *
	 * @param origin As for {@link createDocument}.
	 * @throws {DocumentWriteError} As {@link createDocument}; when the rows cannot be written after the file was
	 *   created, the reason also links the file that was left.
	 * @throws {ReferenceReadError} As {@link createDocument}.
	 */
	async createSpreadsheet(
		input: { title: string; sheets: { title: string; rows: string[][] }[] },
		requester: ChatUser,
		origin?: DocumentOrigin,
	): Promise<CreatedGoogleFile> {
		const token = await this.#token(requester);
		const sheets = input.sheets.map((sheet, index) => ({
			properties: {
				title: sheet.title,
				index,
				gridProperties: {
					rowCount: Math.max(DEFAULT_ROWS, sheet.rows.length),
					columnCount: sheet.rows.reduce(
						(widest, row) => Math.max(widest, row.length),
						DEFAULT_COLUMNS,
					),
				},
			},
		}));
		const created = await this.#call<CreatedSpreadsheet>(
			"Sheets API",
			SHEETS_API,
			token,
			JSON.stringify({
				properties: { title: input.title },
				...(sheets.length === 0 ? {} : { sheets }),
			}),
		);
		const id = requireId(created.spreadsheetId, "Sheets API", this.#words());
		const document = {
			title: created.properties?.title ?? input.title,
			url:
				created.spreadsheetUrl ??
				`https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit`,
		};
		const data: object[] = [];
		for (const [index, sheet] of input.sheets.entries()) {
			if (sheet.rows.length === 0) {
				continue;
			}
			// Google may adjust a title it was given, so the range names the sheet it actually made.
			const title = created.sheets?.[index]?.properties?.title ?? sheet.title;
			data.push({
				range: `${quoteSheetTitle(title)}!A1`,
				majorDimension: "ROWS",
				values: sheet.rows,
			});
		}
		if (data.length > 0) {
			await this.#fill(document, () =>
				this.#call(
					"Sheets API",
					`${SHEETS_API}/${encodeURIComponent(id)}/values:batchUpdate`,
					token,
					JSON.stringify({ valueInputOption: "USER_ENTERED", data }),
				),
			);
		}
		return {
			...document,
			sharedDomain: await this.#describeAndShare(id, token, requester, origin),
		};
	}

	/**
	 * Creates a Google Slides file titled `title` with one `TITLE_AND_BODY` slide per `slides` entry, in order.
	 * Without entries the file keeps Google's blank first slide. The line of `origin` goes into its Drive
	 * description as for {@link createSpreadsheet}.
	 *
	 * @param origin As for {@link createDocument}.
	 * @throws {DocumentWriteError} As {@link createSpreadsheet}.
	 * @throws {ReferenceReadError} As {@link createDocument}.
	 */
	async createPresentation(
		input: { title: string; slides: { title: string; body: string }[] },
		requester: ChatUser,
		origin?: DocumentOrigin,
	): Promise<CreatedGoogleFile> {
		const token = await this.#token(requester);
		const created = await this.#call<CreatedPresentation>(
			"Slides API",
			SLIDES_API,
			token,
			JSON.stringify({ title: input.title }),
		);
		const id = requireId(created.presentationId, "Slides API", this.#words());
		const document = {
			title: created.title ?? input.title,
			url: `https://docs.google.com/presentation/d/${encodeURIComponent(id)}/edit`,
		};
		if (input.slides.length > 0) {
			const requests: object[] = [];
			for (const slide of created.slides ?? []) {
				if (slide.objectId !== undefined) {
					requests.push({ deleteObject: { objectId: slide.objectId } });
				}
			}
			for (const [index, slide] of input.slides.entries()) {
				requests.push(...slideRequests(slide, index));
			}
			await this.#fill(document, () =>
				this.#call(
					"Slides API",
					`${SLIDES_API}/${encodeURIComponent(id)}:batchUpdate`,
					token,
					JSON.stringify({ requests }),
				),
			);
		}
		return {
			...document,
			sharedDomain: await this.#describeAndShare(id, token, requester, origin),
		};
	}

	/**
	 * Adds the line of `origin` (when given) and `markdown` ({@link parseMarkdown}) at the end of the Google Docs
	 * file `documentUrl` links to, in one Docs API `batchUpdate` ({@link appendRequests}) that Google applies whole
	 * or not at all. It targets the revision it read, so edits others make meanwhile are merged rather than
	 * shifting where it writes. Nothing already in the document is changed or removed, and its sharing is left as
	 * it is.
	 *
	 * @param origin As for {@link createDocument}.
	 * @returns The document's title and its edit link.
	 * @throws {DocumentWriteError} When the link is not a Google Docs or Drive file link, there is nothing to add,
	 *   `requester` has not linked a Google account or has not granted `documents`, the file is not a Google Docs
	 *   file they can edit, or Google refuses or fails, with a reason for the thread.
	 * @throws {ReferenceReadError} When the linked account's access token cannot be had.
	 */
	async appendDocument(
		input: { documentUrl: string; markdown: string },
		requester: ChatUser,
		origin?: DocumentOrigin,
	): Promise<CreatedDocument> {
		const words = this.#words();
		const id = parseDocumentId(input.documentUrl, words);
		const content = parseMarkdown(input.markdown);
		if (content.length === 0) {
			throw new DocumentWriteError(words.nothingToAppend);
		}
		const token = await this.#token(requester);
		const options = { action: "append" } as const;
		const document = await this.#call<DocumentShape>(
			"Docs API",
			`${DOCS_API}/${encodeURIComponent(id)}?${new URLSearchParams({
				fields: DOCUMENT_FIELDS,
			})}`,
			token,
			undefined,
			options,
		);
		const end = documentEnd(document);
		if (end === null) {
			console.error(`Google Docs API answered document ${id} with no body`);
			throw new DocumentWriteError(words.noDocumentBody);
		}
		const named =
			origin === undefined
				? undefined
				: await this.#named(origin, requester, token);
		const requests = appendRequests(
			[
				...(named === undefined ? [] : [this.#originBlock("appended", named)]),
				...content,
			],
			end,
		);
		await this.#call(
			"Docs API",
			`${DOCS_API}/${encodeURIComponent(id)}:batchUpdate`,
			token,
			JSON.stringify({
				requests,
				...(document.revisionId === undefined
					? {}
					: { writeControl: { targetRevisionId: document.revisionId } }),
			}),
			options,
		);
		return {
			title: document.title ?? "",
			url: `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`,
		};
	}

	/**
	 * Adds `rows` after the last row with data of a sheet in the Google Sheets file `spreadsheetUrl` links to, in one
	 * Sheets API `batchUpdate` ({@link appendRowsRequest}) that Google applies whole or not at all, so rows others add
	 * meanwhile are not overwritten. The header is looked for in the sheet's first {@link HEADER_ROWS} rows. Nothing
	 * already in the file is changed or removed.
	 *
	 * @param input `sheetTitle` `null` takes the sheet the link was opened at (its `gid`), else the only one.
	 * @param origin Its thread link fills the header's column for it, if any ({@link layOutRow}).
	 * @returns `unresolved`, with nothing added, when the sheet or a column is not found or is ambiguous.
	 * @throws {DocumentWriteError} When the link is not a Google Sheets or Drive file link, `requester` has not linked
	 *   a Google account or has not granted `spreadsheets`, the file is not a Google Sheets file they can edit, or
	 *   Google refuses or fails, with a reason for the thread. A write whose outcome is not known is not retried, and
	 *   its reason says to check the file.
	 * @throws {ReferenceReadError} When the linked account's access token cannot be had.
	 */
	async appendRows(
		input: {
			spreadsheetUrl: string;
			sheetTitle: string | null;
			rows: Record<string, string>[];
		},
		requester: ChatUser,
		origin?: DocumentOrigin,
	): Promise<AppendRowsOutcome> {
		const words = this.#words();
		const { id, gid } = parseSpreadsheetLink(input.spreadsheetUrl, words);
		const token = await this.#token(requester);
		const fileUrl = `${SHEETS_API}/${encodeURIComponent(id)}`;
		const read = <T>(query: Record<string, string>) =>
			this.#call<T>(
				"Sheets API",
				`${fileUrl}?${new URLSearchParams(query)}`,
				token,
				undefined,
				{ action: "readSheet" },
			);
		const file = await read<SpreadsheetShape>({ fields: SPREADSHEET_FIELDS });
		const sheets = gridSheets(file);
		const sheet = chooseSheet(sheets, input.sheetTitle, gid);
		if (sheet === null) {
			const titles = sheets.map(({ title }) => title);
			return {
				kind: "unresolved",
				reason:
					input.sheetTitle === null
						? words.whichSheet(titles)
						: words.noSuchSheet(input.sheetTitle, titles),
			};
		}
		// One row more than the header is looked for in, for the formats below a header in the last of them.
		const lastRow = Math.min(sheet.rowCount, HEADER_ROWS + 1);
		const top = await read<{
			sheets?: { data?: { rowData?: HeaderRowShape[] }[] }[];
		}>({
			ranges: `${quoteSheetTitle(sheet.title)}!1:${lastRow}`,
			fields: HEADER_FIELDS,
		});
		const search = findHeader(top.sheets?.[0]?.data?.[0]?.rowData ?? [], [
			...new Set(input.rows.flatMap((row) => Object.keys(row))),
		]);
		if (search.kind !== "found") {
			return {
				kind: "unresolved",
				reason:
					search.kind === "duplicate"
						? words.duplicateColumn(sheet.title, search.column)
						: search.columns.length === 0
							? words.noHeader(sheet.title)
							: words.noSuchColumns(
									sheet.title,
									search.missing,
									search.columns,
								),
			};
		}
		const { header } = search;
		const rows = input.rows.map((row) =>
			layOutRow(header, row, origin?.threadUrl ?? null),
		);
		await this.#call(
			"Sheets API",
			`${fileUrl}:batchUpdate`,
			token,
			JSON.stringify({ requests: [appendRowsRequest(sheet.id, header, rows)] }),
			{ action: "appendRows" },
		);
		return {
			kind: "appended",
			title: file.properties?.title ?? "",
			url: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit#gid=${sheet.id}`,
			sheetTitle: sheet.title,
			rows: rows.map((row) =>
				row.flatMap((value, index) =>
					value === "" ? [] : [{ column: header.columns[index], value }],
				),
			),
		};
	}

	/**
	 * Names the requester for the line of `origin`: by `origin.requesterName`, else by the linked account's address,
	 * which is read only then and handed on so that sharing does not read it again.
	 *
	 * @returns `email` is `undefined` when it was not read, `null` when Google did not tell it.
	 */
	async #named(
		origin: DocumentOrigin,
		requester: ChatUser,
		token: string,
	): Promise<Named> {
		if (origin.requesterName !== null) {
			return {
				origin,
				label: requesterLabel(origin, requester),
				email: undefined,
			};
		}
		const email = await this.#accountEmail(token);
		return {
			origin,
			label: requesterLabel(origin, requester, email),
			email,
		};
	}

	#originBlock(write: DocumentWrite, named: Named): MarkdownBlock {
		return originBlock(write, named.origin, named.label, this.#locale());
	}

	/**
	 * Writes the line of `origin` into the Drive description of a Sheets or Slides file just created, then shares
	 * it ({@link shareWithOrganization}).
	 *
	 * @returns As {@link shareWithOrganization}.
	 */
	async #describeAndShare(
		fileId: string,
		token: string,
		requester: ChatUser,
		origin: DocumentOrigin | undefined,
	): Promise<string | null> {
		if (origin === undefined) {
			return this.#shareWithOrganization(fileId, token);
		}
		const named = await this.#named(origin, requester, token);
		try {
			await this.#call(
				"Drive API",
				`${DRIVE_API}/files/${encodeURIComponent(fileId)}?${new URLSearchParams({ fields: "id" })}`,
				token,
				JSON.stringify({
					description: originText(
						"created",
						origin,
						named.label,
						this.#locale(),
					),
				}),
				{ method: "PATCH" },
			);
		} catch (error) {
			// The file is made and its link is what the user asked for; the refusal is logged by #call.
			if (!(error instanceof DocumentWriteError)) {
				throw error;
			}
		}
		return this.#shareWithOrganization(fileId, token, named.email);
	}

	/**
	 * Returns the linked account's address, from Drive's `about.get`.
	 *
	 * @returns `null` when Drive refuses or fails, or does not tell it.
	 */
	async #accountEmail(token: string): Promise<string | null> {
		try {
			const about = await this.#call<DriveAbout>(
				"Drive API",
				`${DRIVE_API}/about?${new URLSearchParams({ fields: "user(emailAddress)" })}`,
				token,
			);
			return about.user?.emailAddress ?? null;
		} catch (error) {
			if (error instanceof DocumentWriteError) {
				return null;
			}
			throw error;
		}
	}

	/**
	 * Lets anyone in the token's account's Workspace domain read the file `fileId` through its link.
	 *
	 * @param email The account's address when it was already read ({@link accountEmail}); read here when
	 *   `undefined`.
	 * @returns The domain shared with, or `null` when the account is a personal one, or Drive refuses or fails
	 *   (the domain's admin may forbid sharing outside named people); the file is kept unshared then.
	 */
	async #shareWithOrganization(
		fileId: string,
		token: string,
		email?: string | null,
	): Promise<string | null> {
		const address =
			email === undefined ? await this.#accountEmail(token) : email;
		const domain = address?.split("@")[1]?.toLowerCase();
		if (domain === undefined || domain === "" || CONSUMER_DOMAINS.has(domain)) {
			return null;
		}
		try {
			await this.#call(
				"Drive API",
				`${DRIVE_API}/files/${encodeURIComponent(fileId)}/permissions?${new URLSearchParams({ fields: "id" })}`,
				token,
				JSON.stringify({
					type: "domain",
					role: "reader",
					domain,
					allowFileDiscovery: false,
				}),
			);
			return domain;
		} catch (error) {
			// The file is made and its link is what the user asked for, so a failed share leaves it private.
			if (error instanceof DocumentWriteError) {
				return null;
			}
			throw error;
		}
	}

	async #token(requester: ChatUser): Promise<string> {
		const token = await this.#tokens.accessToken(requester);
		if (token === null) {
			throw new DocumentWriteError(this.#words().notLinked);
		}
		return token;
	}

	/** Runs `write` on a file already created, telling the user where the half-made file is if it fails. */
	async #fill(
		document: { title: string; url: string },
		write: () => Promise<unknown>,
	): Promise<void> {
		try {
			await write();
		} catch (error) {
			if (!(error instanceof DocumentWriteError)) {
				throw error;
			}
			throw new DocumentWriteError(
				this.#words().leftEmpty(error.message, document.title, document.url),
			);
		}
	}

	/**
	 * Calls a Google API with the requester's token: `GET` without `body`, else `options.method` (`POST` by default)
	 * with `body` as `options.contentType` (JSON by default).
	 *
	 * @param options `action` picks the wording of a failure.
	 * @throws {DocumentWriteError} When the call fails or is refused, with a reason for the thread.
	 */
	async #call<T>(
		api: GoogleApi,
		url: string,
		token: string,
		body?: string,
		options: {
			method?: "POST" | "PATCH";
			contentType?: string;
			action?: WriteAction;
		} = {},
	): Promise<T> {
		const words = this.#words();
		const action = options.action ?? "create";
		let response: Response;
		try {
			response = await this.#fetch(
				url,
				body === undefined
					? { method: "GET", headers: { Authorization: `Bearer ${token}` } }
					: {
							method: options.method ?? "POST",
							headers: {
								Authorization: `Bearer ${token}`,
								"Content-Type":
									options.contentType ?? "application/json; charset=UTF-8",
							},
							body,
						},
			);
		} catch (error) {
			console.error(`Google ${api} could not be called`, error);
			throw new DocumentWriteError(
				action === "appendRows" ? words.rowsUnconfirmed : words.unreachable,
			);
		}
		if (!response.ok) {
			const reason = await errorReason(response);
			console.warn(
				`Google ${api} ${new URL(url).pathname} failed: ${response.status} ${reason ?? ""}`.trim(),
			);
			throw new DocumentWriteError(
				messageFor(api, response.status, reason, words, action),
			);
		}
		try {
			return (await response.json()) as T;
		} catch {
			console.error(`Google ${api} answered without JSON`);
			throw new DocumentWriteError(
				action === "appendRows"
					? words.rowsUnconfirmed
					: words.noAnswer(api, response.status),
			);
		}
	}
}

/**
 * Returns the {@link GoogleDriveFileWriter} that gets access tokens from {@link googleAccessTokensFor}.
 *
 * @param deps As for {@link googleAccessTokensFor}; `fetch` is also used for the Google APIs, and `locale`, the
 *   thread's language, is the language of the writer's reasons as well.
 */
export function googleFileWriterFor(
	env: Env,
	deps: GoogleCredentialsDeps & { locale: LocaleSource },
): GoogleDriveFileWriter {
	return new GoogleDriveFileWriter({
		tokens: googleAccessTokensFor(env, deps),
		fetch: deps.fetch,
		locale: deps.locale,
	});
}

/**
 * Turns Markdown into the HTML that Drive converts into a Google Docs file: headings into `h1`–`h3`, lists
 * (with their numbering and nesting) into `ul` / `ol`, checkboxes into ☐ / ☑, code blocks into `pre`, quotes
 * into `blockquote`, tables into bordered `table`s, and line breaks inside a paragraph into `br`. Links keep
 * only `http`, `https` and `mailto` targets; others become their text. Every piece of text is escaped.
 *
 * @param markdown Parsed with {@link parseMarkdown}.
 * @param title The HTML document's `title`.
 * @returns A whole HTML document.
 */
export function markdownToHtml(markdown: string, title: string): string {
	return htmlDocument(parseMarkdown(markdown), title);
}

/** Returns `blocks` as a whole HTML document titled `title`, as {@link markdownToHtml} does. */
function htmlDocument(blocks: MarkdownBlock[], title: string): string {
	return [
		"<!DOCTYPE html>",
		'<html><head><meta charset="utf-8">',
		`<title>${escapeHtml(title)}</title>`,
		"</head><body>",
		blocksToHtml(blocks),
		"</body></html>",
	].join("");
}

/**
 * Returns the ID of the Google Docs file a link names: `docs.google.com/document/d/<id>`, or a Drive link
 * (`drive.google.com/file/d/<id>`, `drive.google.com/open?id=<id>`), whose file the Docs API refuses if it is not
 * a document.
 *
 * @throws {DocumentWriteError} If `url` is not a URL, links to a Sheets or Slides file, or is no such link.
 */
function parseDocumentId(url: string, words: GoogleWriterWords): string {
	return parseFileLink(url, "document", {
		notUrl: words.notDocumentUrl(url),
		otherKind: words.notDocument,
		notLink: words.notDocumentLink,
	}).id;
}

/** Returns the file's ID and the sheet the link was opened at (`gid`, in its fragment or query), if it says. */
function parseSpreadsheetLink(
	url: string,
	words: GoogleWriterWords,
): { id: string; gid: number | null } {
	const { id, parsed } = parseFileLink(url, "spreadsheets", {
		notUrl: words.notSpreadsheetUrl(url),
		otherKind: words.notSpreadsheet,
		notLink: words.notSpreadsheetLink,
	});
	const gid =
		new URLSearchParams(parsed.hash.slice(1)).get("gid") ??
		parsed.searchParams.get("gid");
	return { id, gid: gid !== null && /^\d+$/.test(gid) ? Number(gid) : null };
}

/**
 * Reads the link to a Google file of one kind, or to any file on Drive.
 *
 * @param kind The kind, as `docs.google.com` links name it.
 * @param reasons What is thrown for text that is not a URL, a link to another kind of Google file, and any other link.
 */
function parseFileLink(
	url: string,
	kind: keyof typeof FILE_PATHS,
	reasons: { notUrl: string; otherKind: string; notLink: string },
): { id: string; parsed: URL } {
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new DocumentWriteError(reasons.notUrl);
	}
	let id: string | null | undefined;
	if (parsed.protocol === "https:" && parsed.hostname === "docs.google.com") {
		id = FILE_PATHS[kind].exec(parsed.pathname)?.[1];
		const linked = DOCS_FILE_PATH.exec(parsed.pathname)?.[1];
		if (linked !== undefined && linked !== kind) {
			throw new DocumentWriteError(reasons.otherKind);
		}
	} else if (
		parsed.protocol === "https:" &&
		parsed.hostname === "drive.google.com"
	) {
		id =
			parsed.pathname === "/open"
				? parsed.searchParams.get("id")
				: DRIVE_FILE_PATH.exec(parsed.pathname)?.[1];
	}
	if (id === null || id === undefined || !FILE_ID.test(id)) {
		throw new DocumentWriteError(reasons.notLink);
	}
	return { id, parsed };
}

function blocksToHtml(blocks: MarkdownBlock[]): string {
	return blocks.map(blockToHtml).join("");
}

function blockToHtml(block: MarkdownBlock): string {
	switch (block.type) {
		case "heading":
			return `<h${block.level}>${inlinesToHtml(block.content)}</h${block.level}>`;
		case "paragraph":
			return `<p>${inlinesToHtml(block.content)}</p>`;
		case "list": {
			const tag = block.ordered ? "ol" : "ul";
			const start =
				block.ordered && block.start !== 1 ? ` start="${block.start}"` : "";
			return `<${tag}${start}>${block.items.map(listItemToHtml).join("")}</${tag}>`;
		}
		case "code":
			return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
		case "quote":
			return `<blockquote>${blocksToHtml(block.children)}</blockquote>`;
		case "divider":
			return "<hr>";
		case "table": {
			const header = tableRowToHtml("th", block.header, block.align);
			const rows = block.rows
				.map((row) => tableRowToHtml("td", row, block.align))
				.join("");
			return `<table style="border-collapse:collapse"><thead>${header}</thead><tbody>${rows}</tbody></table>`;
		}
	}
}

// Docs draws an imported table without borders unless the cells have them.
function tableRowToHtml(
	tag: "th" | "td",
	cells: MarkdownInline[][],
	align: MarkdownTableAlignment[],
): string {
	const html = cells.map((content, column) => {
		const alignment = align[column];
		const style = alignment
			? `${CELL_STYLE};text-align:${alignment}`
			: CELL_STYLE;
		return `<${tag} style="${style}">${inlinesToHtml(content)}</${tag}>`;
	});
	return `<tr>${html.join("")}</tr>`;
}

function listItemToHtml(item: MarkdownListItem): string {
	const box = item.checked === null ? "" : item.checked ? "☑ " : "☐ ";
	return `<li>${box}${inlinesToHtml(item.content)}${blocksToHtml(item.children)}</li>`;
}

function inlinesToHtml(inlines: MarkdownInline[]): string {
	return inlines.map(inlineToHtml).join("");
}

function inlineToHtml(node: MarkdownInline): string {
	switch (node.type) {
		case "text":
			return escapeHtml(node.text).replaceAll("\n", "<br>");
		case "bold":
			return `<b>${inlinesToHtml(node.children)}</b>`;
		case "italic":
			return `<i>${inlinesToHtml(node.children)}</i>`;
		case "strikethrough":
			return `<s>${inlinesToHtml(node.children)}</s>`;
		case "code":
			return `<code>${escapeHtml(node.text)}</code>`;
		case "link":
			return isLinkable(node.url)
				? `<a href="${escapeHtml(node.url)}">${inlinesToHtml(node.children)}</a>`
				: inlinesToHtml(node.children);
	}
}

function isLinkable(url: string): boolean {
	try {
		return LINK_SCHEMES.has(new URL(url).protocol);
	} catch {
		return false;
	}
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

// Random, so that no title or Markdown the model writes can contain it and split the upload.
function multipartBoundary(): string {
	return `==agent-${crypto.randomUUID()}==`;
}

function slideRequests(
	slide: { title: string; body: string },
	index: number,
): object[] {
	const slideId = `agent_slide_${index}`;
	const titleId = `${slideId}_title`;
	const bodyId = `${slideId}_body`;
	const requests: object[] = [
		{
			createSlide: {
				objectId: slideId,
				insertionIndex: index,
				slideLayoutReference: { predefinedLayout: "TITLE_AND_BODY" },
				placeholderIdMappings: [
					{ layoutPlaceholder: { type: "TITLE", index: 0 }, objectId: titleId },
					{ layoutPlaceholder: { type: "BODY", index: 0 }, objectId: bodyId },
				],
			},
		},
	];
	// Slides refuses to insert empty text.
	if (slide.title !== "") {
		requests.push({
			insertText: { objectId: titleId, insertionIndex: 0, text: slide.title },
		});
	}
	if (slide.body !== "") {
		requests.push({
			insertText: { objectId: bodyId, insertionIndex: 0, text: slide.body },
		});
	}
	return requests;
}

/** Quotes a sheet's title for an A1 range, whatever characters it has. */
function quoteSheetTitle(title: string): string {
	return `'${title.replaceAll("'", "''")}'`;
}

function requireId(
	id: string | undefined,
	api: GoogleApi,
	words: GoogleWriterWords,
): string {
	if (id === undefined || id === "") {
		console.error(`Google ${api} answered a create without the file's ID`);
		throw new DocumentWriteError(words.noFileId(api));
	}
	return id;
}

function messageFor(
	api: GoogleApi,
	status: number,
	reason: string | undefined,
	words: GoogleWriterWords,
	action: WriteAction,
): string {
	const detail = `${status}${reason === undefined ? "" : `: ${reason}`}`;
	if (reason === "storageQuotaExceeded") {
		return words.storageQuota;
	}
	if (action === "readSheet" || action === "appendRows") {
		return sheetMessageFor(api, status, reason, words, action);
	}
	const append = action === "append";
	switch (classifyGoogleFailure(status, reason)) {
		case "rateLimited":
			return words.rateLimited;
		case "apiDisabled":
			return append ? words.appendApiDisabled(api) : words.apiDisabled(api);
		case "unauthorized":
			return words.unauthorized;
		case "insufficientScope":
			return append
				? words.insufficientDocumentsScope
				: words.insufficientScope;
		case "forbiddenOrMissing":
			return append ? words.cannotOpenDocument(detail) : words.refused(detail);
		case "tooLarge":
		case "other":
			if (status >= 500) {
				return append
					? words.appendServerError(detail)
					: words.serverError(detail);
			}
			return append
				? words.appendNotAccepted(detail)
				: words.notAccepted(detail);
	}
}

function sheetMessageFor(
	api: GoogleApi,
	status: number,
	reason: string | undefined,
	words: GoogleWriterWords,
	action: "readSheet" | "appendRows",
): string {
	const detail = `${status}${reason === undefined ? "" : `: ${reason}`}`;
	switch (classifyGoogleFailure(status, reason)) {
		case "rateLimited":
			return words.rateLimited;
		case "apiDisabled":
			return words.sheetApiDisabled(api);
		case "unauthorized":
			return words.unauthorized;
		case "insufficientScope":
			return words.insufficientSheetsScope;
		case "forbiddenOrMissing":
			// A link made before `spreadsheets` was asked for can read the file, and its `drive.file` is refused the
			// write as a file out of reach rather than as a missing scope.
			return action === "appendRows"
				? words.cannotEditSpreadsheet(detail)
				: words.cannotOpenSpreadsheet(detail);
		case "tooLarge":
		case "other":
			if (status >= 500) {
				return action === "appendRows"
					? words.rowsUnconfirmed
					: words.sheetServerError(detail);
			}
			return words.rowsNotAccepted(detail);
	}
}
