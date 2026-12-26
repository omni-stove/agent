import type { Locale } from "../i18n/locale";
import { GoogleReferenceReader } from "../references/google";
import {
	type GoogleAccessTokens,
	ReferenceReadError,
	type ReferenceReader,
	type ReferenceSnapshot,
} from "../references/types";
import type { ChatUser } from "../types";
import {
	DRIVE_MIME,
	type DriveCorpus,
	DriveFiles,
	type DriveHit,
} from "./drive";
import { documentFolderWords } from "./messages";
import type { DocumentFolder, DocumentFolderStore } from "./store";

/** The most documents one search returns. */
export const MAX_SEARCH_RESULTS = 5;

/** The longest query, in characters. */
export const MAX_QUERY_LENGTH = 200;

/** The most words of a query that are searched for; the rest are left out. */
export const MAX_QUERY_TERMS = 5;

/** The most excerpts given for one document. */
export const MAX_EXCERPTS = 3;

// How many characters an excerpt takes before and after the word it was found at.
const EXCERPT_RADIUS = 80;
// A word common in a long document would otherwise be matched thousands of times for three excerpts.
const MAX_MATCHES = 50;
// Each Drive call is a subrequest of the Worker, whose number per invocation is limited, so the pages of results looked
// through and the folders looked up to tell where a result is are both bounded.
const PAGE_SIZE = 50;
const MAX_PAGES = 2;
const MAX_PARENT_LOOKUPS = 40;
// A loop of parents cannot happen on Drive, but a fake or a broken answer must not hold the search.
const MAX_DEPTH = 30;

/** What {@link searchDocuments} works with. */
export interface DocumentSearchDeps {
	folders: Pick<DocumentFolderStore, "list">;
	/** The access tokens of the people who linked Google, whose `drive.readonly` the search uses. */
	tokens: GoogleAccessTokens;
	/** Defaults to the global one; tests pass a fake Drive. */
	fetch?: typeof fetch;
	/** Reads a found document; defaults to the {@link GoogleReferenceReader} with the searcher's token and `fetch`. */
	reader?: ReferenceReader;
}

/** A document found under a registered folder. */
export interface FoundDocument {
	title: string;
	/** The link that opens it in the browser. */
	url: string;
	/** When it was last changed, in RFC 3339 as Drive gives it. */
	modifiedTime: string;
	/** The registered folder it was found under. */
	folder: Pick<DocumentFolder, "folderId" | "name">;
	/** The parts of its content where the query's words were found, in the order they appear; at most {@link MAX_EXCERPTS}. */
	excerpts: string[];
	/** Why its content was not read, in the language searched in; `null` when it was. */
	unreadable: string | null;
}

/**
 * What {@link searchDocuments} found, or why it could search nothing:
 *
 * - `no_folders`: no folder is registered.
 * - `not_linked`: the person searching has not linked Google.
 * - `no_access`: they can see none of the registered folders (or none exists any longer).
 * - `none`: nothing under the folders they can see matched.
 * - `found`: what matched.
 *
 * `hidden` lists the registered folders they cannot see, which were not searched.
 */
export type DocumentSearchResult =
	| { kind: "no_folders" }
	| { kind: "not_linked" }
	| { kind: "no_access"; hidden: DocumentFolder[] }
	| { kind: "none"; hidden: DocumentFolder[] }
	| { kind: "found"; documents: FoundDocument[]; hidden: DocumentFolder[] };

/**
 * Searches the documents in the folders the admins registered, and in the folders under them, for `query`, with the
 * Google link of `user`, so that only what they can open is found. Each document Drive returns is kept only when its
 * folders lead up to a registered one, followed in code; whatever else Drive returns is dropped. The folders are not
 * chosen by the caller: all registered ones that `user` can see are searched.
 *
 * Up to {@link MAX_SEARCH_RESULTS} documents are returned, each with its title, link, when it was changed and up to
 * {@link MAX_EXCERPTS} excerpts of where the query's words are. Only Google Docs and Sheets are read, with the Google
 * reader; other files are returned with the reason their content was not read, as is a document the reader refused.
 *
 * @param input `query` is the words to find, separated by spaces; each of the first {@link MAX_QUERY_TERMS} has to be
 *   in a document. `locale` is the language of the reasons.
 * @throws {RangeError} When `query` has no words or is over {@link MAX_QUERY_LENGTH} characters.
 * @throws {ReferenceReadError} When `user`'s Google token cannot be refreshed, or Drive refuses or fails other than
 *   for a folder or file they cannot see, with the reason to post.
 */
export async function searchDocuments(
	deps: DocumentSearchDeps,
	input: { query: string; user: ChatUser; locale: Locale },
): Promise<DocumentSearchResult> {
	const terms = queryTerms(input.query);
	const folders = await deps.folders.list();
	if (folders.length === 0) {
		return { kind: "no_folders" };
	}
	const token = await deps.tokens.accessToken(input.user);
	if (token === null) {
		return { kind: "not_linked" };
	}
	const fetcher: typeof fetch = deps.fetch ?? ((url, init) => fetch(url, init));
	const drive = new DriveFiles({
		token,
		fetch: fetcher,
		locale: input.locale,
	});
	const lookups = await Promise.all(
		folders.map(async (folder) => ({
			folder,
			seen: (await drive.folder(folder.folderId)).kind === "folder",
		})),
	);
	const visible = lookups
		.filter((each) => each.seen)
		.map((each) => each.folder);
	const hidden = lookups
		.filter((each) => !each.seen)
		.map((each) => each.folder);
	if (visible.length === 0) {
		return { kind: "no_access", hidden };
	}
	const hits = await confirmedHits(drive, terms, visible);
	if (hits.length === 0) {
		return { kind: "none", hidden };
	}
	const reader =
		deps.reader ??
		new GoogleReferenceReader({
			// The token just refreshed is used again, as each refresh is a call to Google's token endpoint.
			tokens: { accessToken: async () => token },
			fetch: fetcher,
			locale: () => input.locale,
		});
	const documents = await Promise.all(
		hits.map(({ hit, folder }) =>
			foundDocument(reader, hit, folder, terms, input),
		),
	);
	return { kind: "found", documents, hidden };
}

/**
 * Returns the words of `query` that are searched for.
 *
 * @throws {RangeError} As {@link searchDocuments} does.
 */
function queryTerms(query: string): string[] {
	if (query.length > MAX_QUERY_LENGTH) {
		throw new RangeError(
			`the query is over ${MAX_QUERY_LENGTH} characters: ${query.length}`,
		);
	}
	const terms = [...new Set(query.trim().split(/\s+/u))]
		.filter((term) => term !== "")
		.slice(0, MAX_QUERY_TERMS);
	if (terms.length === 0) {
		throw new RangeError("the query has no words");
	}
	return terms;
}

/**
 * Returns the hits Drive gives for `terms` that are under one of `folders`, with the folder, up to
 * {@link MAX_SEARCH_RESULTS}.
 */
async function confirmedHits(
	drive: DriveFiles,
	terms: readonly string[],
	folders: readonly DocumentFolder[],
): Promise<{ hit: DriveHit; folder: DocumentFolder }[]> {
	const registered = new Map(
		folders.map((folder) => [folder.folderId, folder]),
	);
	const drives = new Set(
		folders.flatMap((folder) =>
			folder.driveId === null ? [] : [folder.driveId],
		),
	);
	const inMyDrive = folders.some((folder) => folder.driveId === null);
	const corpora: DriveCorpus[] = [
		...[...drives].map((drive) => ({ drive })),
		...(inMyDrive ? ["user" as const] : []),
	];
	const parentsOf = new Map<string, string[] | null>();
	let lookups = 0;
	let outOfLookups = false;

	const containing = async (hit: DriveHit): Promise<DocumentFolder | null> => {
		// Neither a shared drive with no registered folder nor My Drive with none can hold a registered folder.
		if (hit.driveId === null ? !inMyDrive : !drives.has(hit.driveId)) {
			return null;
		}
		const seen = new Set<string>([hit.id]);
		let level = hit.parents;
		for (let depth = 0; depth < MAX_DEPTH && level.length > 0; depth++) {
			const next: string[] = [];
			for (const id of level) {
				const folder = registered.get(id);
				if (folder !== undefined) {
					return folder;
				}
				if (seen.has(id)) {
					continue;
				}
				seen.add(id);
				let parents = parentsOf.get(id);
				if (parents === undefined) {
					if (lookups >= MAX_PARENT_LOOKUPS) {
						outOfLookups = true;
						continue;
					}
					lookups++;
					parents = await drive.parents(id);
					parentsOf.set(id, parents);
				}
				// A folder the person cannot see leads nowhere that can be checked, so the hit is taken as outside.
				next.push(...(parents ?? []));
			}
			level = next;
		}
		return null;
	};

	const found: { hit: DriveHit; folder: DocumentFolder }[] = [];
	const checked = new Set<string>();
	// A shared drive the user is not a member of answers 404 to files.list even when a folder in it was shared with
	// them, so those are searched together once among everything they can reach; the hits are placed by their parents.
	let needsAllDrives = false;
	for (let round = 0; round < 2; round++) {
		if (round === 1 && !needsAllDrives) {
			break;
		}
		for (const corpus of round === 0 ? corpora : ["allDrives" as const]) {
			let pageToken: string | undefined;
			for (let page = 0; page < MAX_PAGES; page++) {
				const result = await drive.search(terms, corpus, PAGE_SIZE, pageToken);
				if (result.unavailable) {
					needsAllDrives = needsAllDrives || corpus !== "user";
					break;
				}
				for (const hit of result.files) {
					if (checked.has(hit.id)) {
						continue;
					}
					checked.add(hit.id);
					const folder = await containing(hit);
					if (folder !== null) {
						found.push({ hit, folder });
						if (found.length >= MAX_SEARCH_RESULTS) {
							return found;
						}
					}
				}
				if (result.nextPageToken === null) {
					break;
				}
				pageToken = result.nextPageToken;
			}
		}
	}
	if (outOfLookups) {
		console.warn(
			`document search: stopped following folders after ${MAX_PARENT_LOOKUPS} lookups; the hits left unchecked were dropped`,
		);
	}
	return found;
}

async function foundDocument(
	reader: ReferenceReader,
	hit: DriveHit,
	folder: DocumentFolder,
	terms: readonly string[],
	{ user, locale }: { user: ChatUser; locale: Locale },
): Promise<FoundDocument> {
	const base = {
		title: hit.name,
		url: fileUrl(hit),
		modifiedTime: hit.modifiedTime,
		folder: { folderId: folder.folderId, name: folder.name },
	};
	if (
		hit.mimeType !== DRIVE_MIME.document &&
		hit.mimeType !== DRIVE_MIME.spreadsheet
	) {
		return {
			...base,
			excerpts: [],
			unreadable: documentFolderWords(locale).unsupportedKind(hit.mimeType),
		};
	}
	let snapshot: ReferenceSnapshot;
	try {
		snapshot = await reader.read(base.url, user);
	} catch (error) {
		if (!(error instanceof ReferenceReadError)) {
			throw error;
		}
		return { ...base, excerpts: [], unreadable: error.message };
	}
	return {
		...base,
		excerpts: excerptsOf(textOf(snapshot), terms),
		unreadable: null,
	};
}

/** Returns the link that opens `hit`, made from its ID so that it is one the Google reader reads. */
function fileUrl(hit: DriveHit): string {
	const id = encodeURIComponent(hit.id);
	switch (hit.mimeType) {
		case DRIVE_MIME.document:
			return `https://docs.google.com/document/d/${id}/edit`;
		case DRIVE_MIME.spreadsheet:
			return `https://docs.google.com/spreadsheets/d/${id}/edit`;
		default:
			return `https://drive.google.com/file/d/${id}/view`;
	}
}

/** Returns the text of a read document: a Google Docs file's Markdown, or one line per row of a Sheets file. */
function textOf(snapshot: ReferenceSnapshot): string {
	if (typeof snapshot.body !== "string") {
		return "";
	}
	if (snapshot.contentType !== "application/json") {
		return snapshot.body;
	}
	try {
		const sheet = JSON.parse(snapshot.body) as {
			sheets?: { title?: string; values?: unknown[][] }[];
		};
		return (sheet.sheets ?? [])
			.flatMap((each) =>
				(each.values ?? []).map(
					(row) => `${each.title ?? ""}: ${row.map(cellText).join(" | ")}`,
				),
			)
			.join("\n");
	} catch {
		return snapshot.body;
	}
}

function cellText(cell: unknown): string {
	return cell === null || cell === undefined ? "" : String(cell);
}

/**
 * Returns up to {@link MAX_EXCERPTS} parts of `text` around where `terms` are found, case aside, with the whitespace
 * in each made one space, and `…` where an excerpt is cut from the text around it. Excerpts that would overlap are
 * joined.
 */
export function excerptsOf(text: string, terms: readonly string[]): string[] {
	const spans: [number, number][] = [];
	for (const term of terms) {
		// Matched on `text` itself, as lowering the case can change a string's length and shift the positions.
		const pattern = new RegExp(
			term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
			"giu",
		);
		for (const match of text.matchAll(pattern)) {
			const end = match.index + match[0].length;
			spans.push([
				Math.max(0, match.index - EXCERPT_RADIUS),
				Math.min(text.length, end + EXCERPT_RADIUS),
			]);
			if (spans.length >= MAX_MATCHES) {
				break;
			}
		}
	}
	spans.sort((a, b) => a[0] - b[0]);
	const merged: [number, number][] = [];
	for (const span of spans) {
		const last = merged.at(-1);
		if (last !== undefined && span[0] <= last[1]) {
			last[1] = Math.max(last[1], span[1]);
		} else {
			merged.push([span[0], span[1]]);
		}
	}
	return merged.slice(0, MAX_EXCERPTS).map(([start, end]) => {
		const part = text.slice(start, end).replace(/\s+/gu, " ").trim();
		return `${start > 0 ? "…" : ""}${part}${end < text.length ? "…" : ""}`;
	});
}
