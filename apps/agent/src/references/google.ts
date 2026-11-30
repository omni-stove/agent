import type { ChatUser } from "../types";
import {
	type GoogleAccessTokens,
	ReferenceReadError,
	type ReferenceSnapshot,
	type SourceReader,
} from "./types";

const DRIVE_API = "https://www.googleapis.com/drive/v3/files/";
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets/";
// Drive's own limit on exporting Google files is also 10MB, so one limit covers every kind of file the
// planner is given.
const MAX_BYTES = 10 * 1024 * 1024;
const FILE_ID = /^[A-Za-z0-9_-]+$/;
// `/d/e/<token>` is a file published to the web, whose token is not a Drive file ID, so it is not matched.
const DOCS_PATH = /^\/(document|spreadsheets|presentation)\/d\/(?!e\/)([^/]+)/;
const DRIVE_FILE_PATH = /^\/file\/d\/([^/]+)/;

const MIME = {
	document: "application/vnd.google-apps.document",
	spreadsheet: "application/vnd.google-apps.spreadsheet",
	presentation: "application/vnd.google-apps.presentation",
	folder: "application/vnd.google-apps.folder",
	shortcut: "application/vnd.google-apps.shortcut",
} as const;
const GOOGLE_APPS_PREFIX = "application/vnd.google-apps.";

const MESSAGES = {
	notLinked:
		"Google の資料を読むには、先に「Google と連携して」と頼んで Google アカウントを紐付けてください",
	notReadable: "依頼した人がこの資料を読めないか、資料が見つかりません",
	rateLimited:
		"Google の API の呼び出し回数の上限に達しました。しばらくしてからやり直してください",
	unauthorized:
		"Google の認証が通りませんでした。もう一度「Google と連携して」と頼んで Google アカウントを紐付け直してください",
	unreachable:
		"Google に接続できませんでした。しばらくしてからやり直してください",
	tooLarge:
		"10MB を超えるファイルは読めません。必要な部分だけを別のファイルにして渡してください",
	folder:
		"フォルダは読めません。フォルダの中のファイルのリンクを 1 つずつ渡してください",
	shortcut:
		"ショートカットは読めません。ショートカットの先のファイルを開いて、そのリンクを渡してください",
	unsupportedUrl:
		"Google ドキュメント・スプレッドシート・スライド、または Google ドライブのファイルのリンクを渡してください",
};

/** Drive's `files.get` with `fields=id,name,mimeType,size`. */
interface DriveFile {
	id: string;
	name: string;
	mimeType: string;
	/** Bytes as a decimal string; absent for Google Docs, Sheets and Slides, which have no stored bytes. */
	size?: string;
}

/** Google's JSON error body, as far as it is read here. */
interface GoogleErrorBody {
	error?: {
		status?: string;
		errors?: { reason?: string }[];
		details?: { reason?: string }[];
	};
}

/**
 * Reads a Google Docs, Sheets or Slides file, or any file on Google Drive, with the access token of the user
 * who asked for it, so only what they can open in their browser is read.
 *
 * The kind of file is told by Drive's `mimeType`, not by the URL, and each is returned as an original the
 * planner can read without Google: Docs as Markdown, Sheets as the values and formulas of every sheet in
 * JSON (`{ title, sheets: [{ title, values }] }`), Slides as a PDF, and other files as they are stored.
 * Nothing is summarized. Folders, shortcuts, other Google formats (Forms, Drawings…) and files over 10MB are
 * refused with the reason.
 *
 * Needs the OAuth scopes `drive.readonly` (or `drive`) and `spreadsheets.readonly` on the linked account.
 */
export class GoogleReferenceReader implements SourceReader {
	readonly sourceName =
		"Google ドキュメント・スプレッドシート・スライド・ドライブのファイル";
	readonly #tokens: GoogleAccessTokens;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Google API. */
	constructor(deps: { tokens: GoogleAccessTokens; fetch?: typeof fetch }) {
		this.#tokens = deps.tokens;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Returns whether `url` is on `docs.google.com` or `drive.google.com`. Links there that do not name one
	 * file (a folder, the Drive home) are refused by {@link read} with what to pass instead.
	 */
	handles(url: URL): boolean {
		return (
			url.protocol === "https:" &&
			(url.hostname === "docs.google.com" ||
				url.hostname === "drive.google.com")
		);
	}

	/**
	 * Reads the file `url` names as `requester`.
	 *
	 * @throws {ReferenceReadError} When the URL does not name a file, `requester` has not linked a Google
	 *   account, cannot read the file or it does not exist, the file is of a kind or size that is not read,
	 *   or Google refuses or fails.
	 */
	async read(url: string, requester: ChatUser): Promise<ReferenceSnapshot> {
		const fileId = parseGoogleFileId(url);
		const token = await this.#tokens.accessToken(requester);
		if (token === null) {
			throw new ReferenceReadError(MESSAGES.notLinked);
		}
		const file = await this.#json<DriveFile>(
			`${DRIVE_API}${encodeURIComponent(fileId)}?${new URLSearchParams({
				supportsAllDrives: "true",
				fields: "id,name,mimeType,size",
			})}`,
			token,
		);
		const snapshot = (
			kind: string,
			contentType: string,
			body: string | Uint8Array,
		): ReferenceSnapshot => ({
			title: `Google ${kind}: ${file.name}`,
			url: url.trim(),
			contentType,
			body,
		});

		switch (file.mimeType) {
			case MIME.document:
				return snapshot(
					"Docs",
					"text/markdown",
					await this.#export(file.id, "text/markdown", token).then((bytes) =>
						new TextDecoder().decode(bytes),
					),
				);
			case MIME.spreadsheet:
				return snapshot(
					"Sheets",
					"application/json",
					JSON.stringify(await this.#spreadsheet(file.id, token)),
				);
			case MIME.presentation:
				return snapshot(
					"Slides",
					"application/pdf",
					await this.#export(file.id, "application/pdf", token),
				);
			case MIME.folder:
				throw new ReferenceReadError(MESSAGES.folder);
			case MIME.shortcut:
				throw new ReferenceReadError(MESSAGES.shortcut);
		}
		if (file.mimeType.startsWith(GOOGLE_APPS_PREFIX)) {
			throw new ReferenceReadError(
				`この種類の Google のファイル（${file.mimeType}）は読めません。読めるのはドキュメント・スプレッドシート・スライドと、ドライブに置かれた普通のファイルです`,
			);
		}
		if (file.size !== undefined && Number(file.size) > MAX_BYTES) {
			throw new ReferenceReadError(MESSAGES.tooLarge);
		}
		return snapshot(
			"Drive",
			file.mimeType,
			await this.#bytes(
				`${DRIVE_API}${encodeURIComponent(file.id)}?${new URLSearchParams({
					alt: "media",
					supportsAllDrives: "true",
				})}`,
				token,
			),
		);
	}

	#export(
		fileId: string,
		mimeType: string,
		token: string,
	): Promise<Uint8Array> {
		return this.#bytes(
			`${DRIVE_API}${encodeURIComponent(fileId)}/export?${new URLSearchParams({ mimeType })}`,
			token,
		);
	}

	async #spreadsheet(
		spreadsheetId: string,
		token: string,
	): Promise<{
		title: string;
		sheets: { title: string; values: unknown[][] }[];
	}> {
		const base = `${SHEETS_API}${encodeURIComponent(spreadsheetId)}`;
		const meta = await this.#json<{
			properties?: { title?: string };
			sheets?: { properties?: { title?: string } }[];
		}>(
			`${base}?${new URLSearchParams({ fields: "properties.title,sheets.properties.title" })}`,
			token,
		);
		const titles = (meta.sheets ?? []).map(
			(sheet) => sheet.properties?.title ?? "",
		);
		const title = meta.properties?.title ?? "";
		if (titles.length === 0) {
			return { title, sheets: [] };
		}
		const query = new URLSearchParams({ valueRenderOption: "FORMULA" });
		for (const sheetTitle of titles) {
			query.append("ranges", quoteSheetTitle(sheetTitle));
		}
		const batch = await this.#json<{
			valueRanges?: { values?: unknown[][] }[];
		}>(`${base}/values:batchGet?${query}`, token);
		// batchGet answers in the order of `ranges`, and leaves out `values` for an empty sheet.
		return {
			title,
			sheets: titles.map((sheetTitle, index) => ({
				title: sheetTitle,
				values: batch.valueRanges?.[index]?.values ?? [],
			})),
		};
	}

	async #json<T>(url: string, token: string): Promise<T> {
		const response = await this.#get(url, token);
		try {
			return (await response.json()) as T;
		} catch {
			console.error(`Google ${apiName(url)} answered without JSON`);
			throw new ReferenceReadError(
				`Google の API が応答しませんでした（${response.status}）。しばらくしてからやり直してください`,
			);
		}
	}

	async #bytes(url: string, token: string): Promise<Uint8Array> {
		const response = await this.#get(url, token);
		const length = Number(response.headers.get("Content-Length"));
		if (Number.isFinite(length) && length > MAX_BYTES) {
			await response.body?.cancel();
			throw new ReferenceReadError(MESSAGES.tooLarge);
		}
		const bytes = new Uint8Array(await response.arrayBuffer());
		// Drive does not report `size` for every file, so the download itself is checked as well.
		if (bytes.byteLength > MAX_BYTES) {
			throw new ReferenceReadError(MESSAGES.tooLarge);
		}
		return bytes;
	}

	async #get(url: string, token: string): Promise<Response> {
		let response: Response;
		try {
			response = await this.#fetch(url, {
				headers: { Authorization: `Bearer ${token}` },
			});
		} catch (error) {
			console.error(`Google ${apiName(url)} could not be called`, error);
			throw new ReferenceReadError(MESSAGES.unreachable);
		}
		if (response.ok) {
			return response;
		}
		const reason = await errorReason(response);
		console.warn(
			`Google ${apiName(url)} failed: ${response.status} ${reason ?? ""}`.trim(),
		);
		throw new ReferenceReadError(messageFor(response.status, reason));
	}
}

/**
 * Returns the Drive file ID a Google Docs, Sheets, Slides or Drive file URL names.
 *
 * @throws {ReferenceReadError} If `url` is not one of `docs.google.com/{document,spreadsheets,presentation}/d/<id>`,
 *   `drive.google.com/file/d/<id>` or `drive.google.com/open?id=<id>`.
 */
export function parseGoogleFileId(url: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url.trim());
	} catch {
		throw new ReferenceReadError(`${url} は URL として読めません`);
	}
	let id: string | null | undefined;
	if (parsed.protocol === "https:" && parsed.hostname === "docs.google.com") {
		id = DOCS_PATH.exec(parsed.pathname)?.[2];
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
		throw new ReferenceReadError(MESSAGES.unsupportedUrl);
	}
	return id;
}

/** Quotes a sheet's title as an A1 range that selects the whole sheet, whatever characters it has. */
function quoteSheetTitle(title: string): string {
	return `'${title.replaceAll("'", "''")}'`;
}

async function errorReason(response: Response): Promise<string | undefined> {
	try {
		const body = (await response.json()) as GoogleErrorBody;
		return (
			body.error?.errors?.[0]?.reason ??
			body.error?.details?.[0]?.reason ??
			body.error?.status
		);
	} catch {
		return undefined;
	}
}

function messageFor(status: number, reason: string | undefined): string {
	// Drive reports its rate limits and the export size limit as 403, not as 429 or 413.
	if (
		status === 429 ||
		reason === "rateLimitExceeded" ||
		reason === "userRateLimitExceeded" ||
		reason === "RATE_LIMIT_EXCEEDED"
	) {
		return MESSAGES.rateLimited;
	}
	if (reason === "exportSizeLimitExceeded") {
		return MESSAGES.tooLarge;
	}
	if (reason === "accessNotConfigured" || reason === "SERVICE_DISABLED") {
		return "Google Cloud のプロジェクトで Drive API か Sheets API が有効になっていないため読めません。管理者に有効にしてもらってください";
	}
	if (status === 401) {
		return MESSAGES.unauthorized;
	}
	if (status === 403 || status === 404) {
		return MESSAGES.notReadable;
	}
	return `Google から読めませんでした（${status}${reason === undefined ? "" : `: ${reason}`}）。しばらくしてからやり直してください`;
}

/** Names the Google API method `url` calls, for the logs. */
function apiName(url: string): string {
	const { hostname, pathname } = new URL(url);
	if (hostname === "sheets.googleapis.com") {
		return pathname.includes("/values:batchGet")
			? "sheets.values.batchGet"
			: "sheets.get";
	}
	return pathname.endsWith("/export")
		? "drive.files.export"
		: "drive.files.get";
}
