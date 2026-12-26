import { classifyGoogleFailure, errorReason } from "../google/api";
import type { CalendarLinks } from "../google/calendar";
import type { ChatUser } from "../types";

const DRIVE_API = "https://www.googleapis.com/drive/v3/files/";

// files.export of a Google Doc needs one of these; drive.readonly is the one the link asks for (`GOOGLE_SCOPES`).
const READ_SCOPES = new Set([
	"https://www.googleapis.com/auth/drive.readonly",
	"https://www.googleapis.com/auth/drive",
]);

const GOOGLE_DOCUMENT = "application/vnd.google-apps.document";
// A transcript or minutes uploaded as a file rather than written in Docs; other kinds (PDF, Slides…) are not read.
const TEXT_TYPES = new Set(["text/plain", "text/markdown", "text/vtt"]);

/**
 * The most characters of one document given to the model. A long meeting's transcript runs past this; its start
 * is kept, and the result says it was cut.
 */
export const MAX_DOCUMENT_CHARS = 50_000;
// Drive's export is at most 10MB; a text file's download is bounded alike, well over MAX_DOCUMENT_CHARS.
const MAX_BYTES = 10 * 1024 * 1024;

const FILE_ID = /^[A-Za-z0-9_-]+$/;
// `/d/e/<token>` is a document published to the web, whose token is not a Drive file ID.
const DOCS_PATH = /^\/document\/d\/(?!e\/)([^/]+)/;
const DRIVE_FILE_PATH = /^\/file\/d\/([^/]+)/;

/**
 * What {@link GoogleMeetingDocuments.read} gives for one attachment.
 *
 * - `read`: its text, cut at {@link MAX_DOCUMENT_CHARS} when `truncated`.
 * - `notLinked`: the user has not linked Google, or the link lacks a scope that reads Drive.
 * - `noAccess`: the user cannot open the file, it is gone, or Google says the token lacks the scope.
 * - `unsupported`: the file is neither a Google Doc nor a text file, so it is not minutes or a transcript to read.
 */
export type MeetingDocumentRead =
	| { kind: "read"; text: string; truncated: boolean }
	| { kind: "notLinked" }
	| { kind: "noAccess" }
	| { kind: "unsupported" };

/** Reads an event's attachment for the meeting prep; {@link GoogleMeetingDocuments} is one. */
export interface MeetingDocuments {
	/**
	 * Reads the file `url` names as `user`.
	 *
	 * @throws {MeetingDocumentError} When the link cannot be used, Drive cannot be reached, or fails.
	 */
	read(user: ChatUser, url: string): Promise<MeetingDocumentRead>;
}

/** Raised when a document could not be read for a reason other than the user's access. */
export class MeetingDocumentError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "MeetingDocumentError";
	}
}

/**
 * Returns the Drive file ID of a Google Docs document URL or a Drive file URL, the forms an event's attachment
 * takes, or `null` for any other URL.
 */
export function meetingDocumentFileId(url: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:") {
		return null;
	}
	let id: string | null | undefined;
	if (parsed.hostname === "docs.google.com") {
		id = DOCS_PATH.exec(parsed.pathname)?.[1];
	} else if (parsed.hostname === "drive.google.com") {
		id =
			parsed.pathname === "/open"
				? parsed.searchParams.get("id")
				: DRIVE_FILE_PATH.exec(parsed.pathname)?.[1];
	}
	return id !== null && id !== undefined && FILE_ID.test(id) ? id : null;
}

/**
 * Reads the minutes or the transcript attached to a past meeting with Drive, with the access token of the user
 * the prep is for, so only what they can open in their browser is read: a Google Doc as plain text, a text file
 * as stored.
 *
 * Needs `drive.readonly` (or `drive`) on the linked account and the Drive API enabled on the Google Cloud project.
 */
export class GoogleMeetingDocuments implements MeetingDocuments {
	readonly #links: CalendarLinks;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one; tests pass a fake Drive API. */
	constructor(deps: { links: CalendarLinks; fetch?: typeof fetch }) {
		this.#links = deps.links;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Reads the file `url` names as `user`.
	 *
	 * @returns `unsupported` also when `url` names no Drive file.
	 * @throws {MeetingDocumentError} When the link or its token cannot be read, Drive cannot be reached, refuses
	 *   for another reason, or answers something that cannot be read.
	 */
	async read(user: ChatUser, url: string): Promise<MeetingDocumentRead> {
		const fileId = meetingDocumentFileId(url);
		if (fileId === null) {
			return { kind: "unsupported" };
		}
		const token = await this.#token(user);
		if (token === null) {
			return { kind: "notLinked" };
		}
		const file = await this.#get(
			"drive.files.get",
			`${DRIVE_API}${encodeURIComponent(fileId)}?${new URLSearchParams({
				supportsAllDrives: "true",
				fields: "id,mimeType,size",
			})}`,
			token,
		);
		if (file === "noAccess") {
			return { kind: "noAccess" };
		}
		let meta: { mimeType?: unknown; size?: unknown };
		try {
			meta = (await file.json()) as { mimeType?: unknown; size?: unknown };
		} catch (error) {
			throw new MeetingDocumentError(
				"Google Drive API files.get answered without JSON",
				{ cause: error },
			);
		}
		let content: Response | "noAccess";
		if (meta?.mimeType === GOOGLE_DOCUMENT) {
			content = await this.#get(
				"drive.files.export",
				`${DRIVE_API}${encodeURIComponent(fileId)}/export?${new URLSearchParams({ mimeType: "text/plain" })}`,
				token,
			);
		} else if (
			typeof meta?.mimeType === "string" &&
			TEXT_TYPES.has(meta.mimeType)
		) {
			if (Number(meta.size) > MAX_BYTES) {
				throw new MeetingDocumentError(
					`the file ${fileId} is over ${MAX_BYTES} bytes`,
				);
			}
			content = await this.#get(
				"drive.files.get (media)",
				`${DRIVE_API}${encodeURIComponent(fileId)}?${new URLSearchParams({
					alt: "media",
					supportsAllDrives: "true",
				})}`,
				token,
			);
		} else {
			return { kind: "unsupported" };
		}
		if (content === "noAccess") {
			return { kind: "noAccess" };
		}
		const length = Number(content.headers.get("Content-Length"));
		if (Number.isFinite(length) && length > MAX_BYTES) {
			await content.body?.cancel();
			throw new MeetingDocumentError(
				`the file ${fileId} is over ${MAX_BYTES} bytes`,
			);
		}
		let text: string;
		try {
			text = await content.text();
		} catch (error) {
			throw new MeetingDocumentError(
				`the file ${fileId} could not be downloaded`,
				{ cause: error },
			);
		}
		// Drive's text/plain export starts with a byte order mark.
		const body = text.replace(/^﻿/, "");
		return {
			kind: "read",
			text: body.slice(0, MAX_DOCUMENT_CHARS),
			truncated: body.length > MAX_DOCUMENT_CHARS,
		};
	}

	/** Returns `user`'s access token, or `null` when they have not linked or the link lacks a scope that reads Drive. */
	async #token(user: ChatUser): Promise<string | null> {
		try {
			const link = await this.#links.find(user);
			if (
				link === null ||
				!link.scopes.split(/\s+/).some((scope) => READ_SCOPES.has(scope))
			) {
				return null;
			}
			return await this.#links.accessToken(user);
		} catch (error) {
			throw new MeetingDocumentError(
				`the Google link of ${user.platform}:${user.userId} cannot be used`,
				{ cause: error },
			);
		}
	}

	/** Calls Drive's `method` at `url`, returning the response, or `noAccess` when Google refuses the user. */
	async #get(
		method: string,
		url: string,
		token: string,
	): Promise<Response | "noAccess"> {
		let response: Response;
		try {
			response = await this.#fetch(url, {
				headers: { Authorization: `Bearer ${token}` },
			});
		} catch (error) {
			throw new MeetingDocumentError(
				`Google Drive API ${method} could not be called`,
				{ cause: error },
			);
		}
		if (response.ok) {
			return response;
		}
		const reason = await errorReason(response);
		const failure = classifyGoogleFailure(response.status, reason);
		if (failure === "insufficientScope" || failure === "forbiddenOrMissing") {
			return "noAccess";
		}
		throw new MeetingDocumentError(
			`Google Drive API ${method} failed: ${response.status} ${reason ?? failure}`,
		);
	}
}
