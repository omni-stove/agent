import { DriveFiles } from "../../document-search/drive";
import { folderUrl, parseFolderLink } from "../../document-search/folder-link";
import { documentFolderWords } from "../../document-search/messages";
import type {
	DocumentFolder,
	DocumentFolderStore,
} from "../../document-search/store";
import type { GoogleAccessTokens } from "../../references/types";
import type { ConversationTool, ToolContext, UserRegistry } from "../../types";
import { checkAdmin } from "../../users/access";
import type { AdminCheck } from "../../users/admins";
import { ToolError } from "../errors";

/** What `document_folder` does with the folders documents are searched in. */
export type DocumentFolderOperation = "add" | "list" | "remove";

const OPERATIONS: readonly DocumentFolderOperation[] = [
	"add",
	"list",
	"remove",
];

/**
 * The most folders that may be registered on one platform, as each is looked up on Drive at every search.
 *
 * @feature document_folder
 */
export const MAX_DOCUMENT_FOLDERS = 20;

/** The input of `document_folder`, as the model sends it. `add` and `remove` read `folder`. */
export interface DocumentFolderInput {
	operation: DocumentFolderOperation;
	/** The link to the Google Drive folder or shared drive. */
	folder?: string;
}

/** A registered folder as `document_folder` tells the model of it. */
export interface DocumentFolderListing {
	name: string;
	url: string;
	shared_drive: boolean;
}

/** What `document_folder` returns to the model: the text to post, and the folders it is about. */
export interface DocumentFolderOutput {
	reply: string;
	folders: DocumentFolderListing[];
}

/** What {@link documentFolderTool} works with. */
export interface DocumentFolderToolDeps {
	/** The folders registered on the platform of the thread. */
	folders: DocumentFolderStore;
	users: UserRegistry;
	admins: AdminCheck;
	/** The Google access tokens, with which the admin's link checks the folder before it is registered. */
	tokens: GoogleAccessTokens;
	/** Defaults to the global one; tests pass a fake Drive. */
	fetch?: typeof fetch;
}

/**
 * Builds the conversation tool `document_folder`, with which the agent's admins choose the Google Drive folders that
 * documents are searched in. Documents are searched nowhere else, since what is found is posted to public channels.
 *
 * - `add` registers a folder, or a shared drive, from its link. The admin's own Google link checks that it is a
 *   folder they can see and gives its name. The reply tells that the title, link and excerpts of the documents in it
 *   and in the folders under it will be posted to the public channel searched in. Up to {@link MAX_DOCUMENT_FOLDERS}
 *   may be registered.
 * - `list` returns the registered folders; anyone may ask.
 * - `remove` unregisters a folder from its link.
 *
 * Only the agent's admins may `add` and `remove`.
 *
 * @throws {ToolError} From `run`, for the model to fix when the operation is unknown or the folder's link is missing
 *   or is not one of a Drive folder; finally when the caller is not a registered admin, has not linked Google, cannot
 *   see the folder, the link is of a file, the folder is registered already or not registered, or the limit is reached.
 * @throws {ReferenceReadError} From `run`, when the admin's Google token cannot be refreshed or Drive refuses or fails.
 * @feature document_folder
 */
export function documentFolderTool(
	deps: DocumentFolderToolDeps,
): ConversationTool<DocumentFolderInput, DocumentFolderOutput> {
	return {
		name: "document_folder",
		description: [
			"Manage the Google Drive folders that documents are searched in, the only places they are searched.",
			"add registers a folder or a shared drive from its link, list returns the registered ones, remove unregisters one.",
			"Only the agent's admins may add and remove.",
		].join(" "),
		inputSchema: {
			type: "object",
			properties: {
				operation: { type: "string", enum: [...OPERATIONS] },
				folder: {
					type: "string",
					description:
						"For add and remove: the link to the Google Drive folder or shared drive (https://drive.google.com/drive/folders/...), as posted or as list shows it.",
				},
			},
			required: ["operation"],
			additionalProperties: false,
		},
		async run(input, context) {
			switch (input.operation) {
				case "add":
					return add(deps, input, context);
				case "list":
					return list(deps, context);
				case "remove":
					return remove(deps, input, context);
				default:
					throw new ToolError(
						documentFolderWords(context.locale).unknownOperation(
							String(JSON.stringify(input.operation)),
							OPERATIONS,
						),
					);
			}
		},
	};
}

async function add(
	deps: DocumentFolderToolDeps,
	input: DocumentFolderInput,
	context: ToolContext,
): Promise<DocumentFolderOutput> {
	const { user, locale } = context;
	const words = documentFolderWords(locale);
	await requireAdmin(deps, context);
	const folderId = requireFolderId(input.folder, context);
	const registered = await deps.folders.list();
	const already = registered.find((folder) => folder.folderId === folderId);
	if (already !== undefined) {
		throw new ToolError(words.alreadyAdded(already.name), { final: true });
	}
	if (registered.length >= MAX_DOCUMENT_FOLDERS) {
		throw new ToolError(words.full(MAX_DOCUMENT_FOLDERS), { final: true });
	}
	const token = await deps.tokens.accessToken(user);
	if (token === null) {
		throw new ToolError(words.adminNotLinked, { final: true });
	}
	const lookup = await new DriveFiles({
		token,
		fetch: deps.fetch ?? ((url, init) => fetch(url, init)),
		locale,
	}).folder(folderId);
	if (lookup.kind === "hidden") {
		throw new ToolError(words.adminCannotSee, { final: true });
	}
	if (lookup.kind === "not_folder") {
		throw new ToolError(words.notFolder, { final: true });
	}
	const { folder } = lookup;
	const added = await deps.folders.add(
		{ folderId: folder.id, name: folder.name, driveId: folder.driveId },
		user,
		MAX_DOCUMENT_FOLDERS,
	);
	if (added === null) {
		// Another admin registered it, or filled the last place, while Drive was being asked.
		const now = await deps.folders.list();
		const same = now.find((each) => each.folderId === folder.id);
		throw new ToolError(
			same === undefined
				? words.full(MAX_DOCUMENT_FOLDERS)
				: words.alreadyAdded(same.name),
			{ final: true },
		);
	}
	const listing = listingOf(added);
	return { reply: words.added(listing.name, listing.url), folders: [listing] };
}

async function list(
	deps: DocumentFolderToolDeps,
	{ locale }: ToolContext,
): Promise<DocumentFolderOutput> {
	const words = documentFolderWords(locale);
	const folders = (await deps.folders.list()).map(listingOf);
	return {
		reply:
			folders.length === 0
				? words.none
				: [
						words.listed(folders.length),
						...folders.map((folder) =>
							words.listLine(folder.name, folder.url, folder.shared_drive),
						),
					].join("\n"),
		folders,
	};
}

async function remove(
	deps: DocumentFolderToolDeps,
	input: DocumentFolderInput,
	context: ToolContext,
): Promise<DocumentFolderOutput> {
	const words = documentFolderWords(context.locale);
	await requireAdmin(deps, context);
	const folderId = requireFolderId(input.folder, context);
	const removed = await deps.folders.remove(folderId);
	if (removed === null) {
		throw new ToolError(words.notAdded(folderUrl(folderId)), { final: true });
	}
	const listing = listingOf(removed);
	return {
		reply: words.removed(listing.name, listing.url),
		folders: [listing],
	};
}

async function requireAdmin(
	deps: DocumentFolderToolDeps,
	{ user, locale }: ToolContext,
): Promise<void> {
	const admin = await checkAdmin(
		{ users: deps.users, admins: deps.admins },
		user,
		locale,
	);
	if (!admin.ok) {
		throw new ToolError(admin.reason, { final: true });
	}
}

function requireFolderId(given: unknown, { locale }: ToolContext): string {
	const words = documentFolderWords(locale);
	const text = typeof given === "string" ? given.trim() : "";
	if (text === "") {
		throw new ToolError(words.folderMissing);
	}
	const folderId = parseFolderLink(text);
	if (folderId === null) {
		throw new ToolError(words.notFolderLink(JSON.stringify(text)));
	}
	return folderId;
}

function listingOf(folder: DocumentFolder): DocumentFolderListing {
	return {
		name: folder.name,
		url: folderUrl(folder.folderId),
		shared_drive: folder.driveId === folder.folderId,
	};
}
