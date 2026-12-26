import type { ChatUser } from "../types";

/** A file of {@link fakeDrive}. */
export interface FakeDriveFile {
	name: string;
	mimeType: string;
	/** The folders it is directly in. */
	parents?: string[];
	/** The shared drive it is in. */
	driveId?: string;
	trashed?: boolean;
	/** The access tokens Drive answers 404 to for it, as for a file not shared with them. */
	hiddenFrom?: string[];
	/** For a Google Docs file: the Markdown it exports as. */
	markdown?: string;
	/** For a Google Sheets file: its sheets. */
	sheets?: { title: string; values: unknown[][] }[];
	modifiedTime?: string;
}

/**
 * A fake of the Drive and Sheets APIs over `files`, by ID, and of the Google access tokens: each user in `tokens` has
 * linked Google with the token given, and anyone else has not.
 *
 * `files.list` answers, for any query, the files of `searchResults` in the corpus asked for (a shared drive's, or those
 * in no shared drive), in that order, so that a test decides what Drive "found", including files outside every
 * registered folder. `calls` records every URL asked.
 */
export function fakeDrive(input: {
	files: Record<string, FakeDriveFile>;
	searchResults?: string[];
	tokens: Record<string, string>;
	/** Answers `files.list` with this status instead, for a failing Drive. */
	listStatus?: number;
}) {
	const calls: URL[] = [];
	const notFound = () =>
		Response.json(
			{ error: { code: 404, errors: [{ reason: "notFound" }] } },
			{ status: 404 },
		);
	const fetcher = (async (request: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(request));
		calls.push(url);
		const token = (new Headers(init?.headers).get("Authorization") ?? "")
			.replace(/^Bearer /, "")
			.trim();
		const visible = (id: string) => {
			const file = input.files[id];
			return file !== undefined && !(file.hiddenFrom ?? []).includes(token)
				? file
				: undefined;
		};
		if (url.hostname === "www.googleapis.com") {
			const path = url.pathname.replace(/^\/drive\/v3\/files/, "");
			if (path === "") {
				if (input.listStatus !== undefined) {
					return Response.json(
						{ error: { code: input.listStatus } },
						{ status: input.listStatus },
					);
				}
				const driveId = url.searchParams.get("driveId");
				const corpora = url.searchParams.get("corpora");
				const files = (input.searchResults ?? []).flatMap((id) => {
					const file = visible(id);
					if (file === undefined) {
						return [];
					}
					const inCorpus =
						corpora === "drive"
							? file.driveId === driveId
							: file.driveId === undefined;
					return inCorpus ? [{ id, ...fields(file) }] : [];
				});
				return Response.json({ files });
			}
			const [, id = "", action] = path.split("/");
			const file = visible(decodeURIComponent(id));
			if (file === undefined) {
				return notFound();
			}
			if (action === "export") {
				return new Response(file.markdown ?? "");
			}
			return Response.json({
				id: decodeURIComponent(id),
				...fields(file),
				trashed: file.trashed ?? false,
			});
		}
		if (url.hostname === "sheets.googleapis.com") {
			const [, , , id = "", method] = url.pathname.split("/");
			const file = visible(decodeURIComponent(id));
			if (file === undefined) {
				return notFound();
			}
			const sheets = file.sheets ?? [];
			if (method === undefined) {
				return Response.json({
					properties: { title: file.name },
					sheets: sheets.map((sheet) => ({
						properties: { title: sheet.title },
					})),
				});
			}
			return Response.json({
				valueRanges: sheets.map((sheet) => ({ values: sheet.values })),
			});
		}
		return notFound();
	}) as typeof fetch;
	return {
		calls,
		fetch: fetcher,
		tokens: {
			accessToken: async (user: ChatUser) => input.tokens[user.userId] ?? null,
		},
	};
}

function fields(file: FakeDriveFile) {
	return {
		name: file.name,
		mimeType: file.mimeType,
		modifiedTime: file.modifiedTime ?? "2026-12-01T00:00:00.000Z",
		...(file.parents === undefined ? {} : { parents: file.parents }),
		...(file.driveId === undefined ? {} : { driveId: file.driveId }),
	};
}
