import {
	type MarkdownBlock,
	type MarkdownInline,
	type MarkdownListItem,
	type MarkdownTableAlignment,
	parseMarkdown,
} from "../documents/markdown";
import {
	type CreatedGoogleFile,
	DocumentWriteError,
	type GoogleFileWriter,
} from "../documents/types";
import { defaultLocale, type LocaleSource } from "../i18n/locale";
import type { GoogleAccessTokens } from "../references/types";
import type { ChatUser, Env } from "../types";
import { classifyGoogleFailure, errorReason } from "./api";
import {
	type GoogleCredentialsDeps,
	googleAccessTokensFor,
} from "./credentials";

const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3/files";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const SLIDES_API = "https://slides.googleapis.com/v1/presentations";

const DOCUMENT_MIME = "application/vnd.google-apps.document";

// A new sheet has 1000 rows and 26 columns, and a values update outside its grid is refused rather than
// growing it, so the grid is sized to the rows when the sheet is created.
const DEFAULT_ROWS = 1000;
const DEFAULT_COLUMNS = 26;

// Personal Google accounts have no organization to share with, and Drive refuses a domain permission for these.
const CONSUMER_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

const LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const CELL_STYLE = "border:1px solid #000;padding:4px";

const MESSAGES = {
	notLinked:
		"Google にファイルを作るには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください",
	insufficientScope:
		"Google にファイルを作る権限がありません。もう一度「Google と連携して」と頼み、ファイルの作成も許可してください",
	unauthorized:
		"Google の認証が通りませんでした。もう一度「Google と連携して」と頼んで Google アカウントを紐付け直してください",
	rateLimited:
		"Google の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
	unreachable:
		"Google に接続できませんでした。しばらくしてからやり直してください",
	storageQuota:
		"Google ドライブの保存容量が足りないため、ファイルを作れません。ドライブの空きを作ってからやり直してください",
};

/** The Google API a call goes to, for the messages that name it and for the logs. */
type GoogleApi = "Drive API" | "Sheets API" | "Slides API";

/** Drive's `files.create` with `fields=id,name,webViewLink`. */
interface CreatedDriveFile {
	id?: string;
	name?: string;
	webViewLink?: string;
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
 * Needs the OAuth scope `drive.file` on the linked account, and the Drive, Sheets and Slides APIs enabled on
 * the Google Cloud project.
 */
export class GoogleDriveFileWriter implements GoogleFileWriter {
	readonly #tokens: GoogleAccessTokens;
	readonly #fetch: typeof fetch;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `fetch` defaults to the global one; tests pass a fake Google API. `locale` is the language of the
	 *   reasons it throws; defaults to `ja`.
	 */
	constructor(deps: {
		tokens: GoogleAccessTokens;
		fetch?: typeof fetch;
		locale?: LocaleSource;
	}) {
		this.#tokens = deps.tokens;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#locale = deps.locale ?? defaultLocale;
	}

	/**
	 * Creates a Google Docs file titled `title` from `markdown`.
	 *
	 * @throws {DocumentWriteError} When `requester` has not linked a Google account, has not granted
	 *   `drive.file`, or Google refuses or fails, with a reason for the thread.
	 * @throws {ReferenceReadError} When the linked account's access token cannot be had.
	 */
	async createDocument(
		input: { title: string; markdown: string },
		requester: ChatUser,
	): Promise<CreatedGoogleFile> {
		const token = await this.#token(requester);
		const boundary = multipartBoundary();
		const metadata = JSON.stringify({
			name: input.title,
			mimeType: DOCUMENT_MIME,
		});
		// Drive converts uploaded HTML itself; the Docs API would need another API enabled and another scope.
		const html = markdownToHtml(input.markdown, input.title);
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
			`multipart/related; boundary=${boundary}`,
		);
		const id = requireId(file.id, "Drive API");
		return {
			title: file.name ?? input.title,
			url:
				file.webViewLink ??
				`https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`,
			sharedDomain: await this.#shareWithOrganization(id, token),
		};
	}

	/**
	 * Creates a Google Sheets file titled `title` with one sheet per `sheets` entry, in order, each holding
	 * `rows` from A1. Without entries the file has Google's one empty sheet.
	 *
	 * @throws {DocumentWriteError} As {@link createDocument}; when the rows cannot be written after the file was
	 *   created, the reason also links the file that was left.
	 * @throws {ReferenceReadError} As {@link createDocument}.
	 */
	async createSpreadsheet(
		input: { title: string; sheets: { title: string; rows: string[][] }[] },
		requester: ChatUser,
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
		const id = requireId(created.spreadsheetId, "Sheets API");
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
			sharedDomain: await this.#shareWithOrganization(id, token),
		};
	}

	/**
	 * Creates a Google Slides file titled `title` with one `TITLE_AND_BODY` slide per `slides` entry, in order.
	 * Without entries the file keeps Google's blank first slide.
	 *
	 * @throws {DocumentWriteError} As {@link createSpreadsheet}.
	 * @throws {ReferenceReadError} As {@link createDocument}.
	 */
	async createPresentation(
		input: { title: string; slides: { title: string; body: string }[] },
		requester: ChatUser,
	): Promise<CreatedGoogleFile> {
		const token = await this.#token(requester);
		const created = await this.#call<CreatedPresentation>(
			"Slides API",
			SLIDES_API,
			token,
			JSON.stringify({ title: input.title }),
		);
		const id = requireId(created.presentationId, "Slides API");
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
			sharedDomain: await this.#shareWithOrganization(id, token),
		};
	}

	/**
	 * Lets anyone in the token's account's Workspace domain read the file `fileId` through its link.
	 *
	 * @returns The domain shared with, or `null` when the account is a personal one, or Drive refuses or fails
	 *   (the domain's admin may forbid sharing outside named people); the file is kept unshared then.
	 */
	async #shareWithOrganization(
		fileId: string,
		token: string,
	): Promise<string | null> {
		try {
			const about = await this.#call<DriveAbout>(
				"Drive API",
				`${DRIVE_API}/about?${new URLSearchParams({ fields: "user(emailAddress)" })}`,
				token,
			);
			const domain = about.user?.emailAddress?.split("@")[1]?.toLowerCase();
			if (
				domain === undefined ||
				domain === "" ||
				CONSUMER_DOMAINS.has(domain)
			) {
				return null;
			}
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
			throw new DocumentWriteError(MESSAGES.notLinked);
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
				`ファイルは作りましたが、中身を書き込めませんでした。${error.message}\n中身の無いファイルがあなたのドライブに残っています: ${document.title}\n${document.url}`,
			);
		}
	}

	async #call<T>(
		api: GoogleApi,
		url: string,
		token: string,
		body?: string,
		contentType = "application/json; charset=UTF-8",
	): Promise<T> {
		let response: Response;
		try {
			response = await this.#fetch(
				url,
				body === undefined
					? { method: "GET", headers: { Authorization: `Bearer ${token}` } }
					: {
							method: "POST",
							headers: {
								Authorization: `Bearer ${token}`,
								"Content-Type": contentType,
							},
							body,
						},
			);
		} catch (error) {
			console.error(`Google ${api} could not be called`, error);
			throw new DocumentWriteError(MESSAGES.unreachable);
		}
		if (!response.ok) {
			const reason = await errorReason(response);
			console.warn(
				`Google ${api} ${new URL(url).pathname} failed: ${response.status} ${reason ?? ""}`.trim(),
			);
			throw new DocumentWriteError(messageFor(api, response.status, reason));
		}
		try {
			return (await response.json()) as T;
		} catch {
			console.error(`Google ${api} answered without JSON`);
			throw new DocumentWriteError(
				`Google の ${api} が応答しませんでした（${response.status}）。しばらくしてからやり直してください`,
			);
		}
	}
}

/**
 * Returns the {@link GoogleDriveFileWriter} that gets access tokens from {@link googleAccessTokensFor}.
 *
 * @param deps As for {@link googleAccessTokensFor}; `fetch` is also used for the Google APIs.
 */
export function googleFileWriterFor(
	env: Env,
	deps: GoogleCredentialsDeps = {},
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
	return [
		"<!DOCTYPE html>",
		'<html><head><meta charset="utf-8">',
		`<title>${escapeHtml(title)}</title>`,
		"</head><body>",
		blocksToHtml(parseMarkdown(markdown)),
		"</body></html>",
	].join("");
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

function requireId(id: string | undefined, api: GoogleApi): string {
	if (id === undefined || id === "") {
		console.error(`Google ${api} answered a create without the file's ID`);
		throw new DocumentWriteError(
			`Google の ${api} がファイルの ID を返しませんでした。しばらくしてからやり直してください`,
		);
	}
	return id;
}

function messageFor(
	api: GoogleApi,
	status: number,
	reason: string | undefined,
): string {
	const detail = `${status}${reason === undefined ? "" : `: ${reason}`}`;
	if (reason === "storageQuotaExceeded") {
		return MESSAGES.storageQuota;
	}
	switch (classifyGoogleFailure(status, reason)) {
		case "rateLimited":
			return MESSAGES.rateLimited;
		case "apiDisabled":
			return `Google Cloud のプロジェクトで ${api} が有効になっていないため、ファイルを作れません。管理者に ${api} を有効にしてもらってください`;
		case "unauthorized":
			return MESSAGES.unauthorized;
		case "insufficientScope":
			return MESSAGES.insufficientScope;
		case "forbiddenOrMissing":
			return `Google がファイルの作成を断りました（${detail}）`;
		case "tooLarge":
		case "other":
			return status >= 500
				? `Google でエラーが起きたため、ファイルを作れませんでした（${detail}）。しばらくしてからやり直してください`
				: `Google がファイルの作成を受け付けませんでした（${detail}）`;
	}
}
