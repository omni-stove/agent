import type Anthropic from "@anthropic-ai/sdk";
import { ThreadFileError } from "../chat/files";
import type { Locale } from "../i18n/locale";
import type { ReferenceSnapshot } from "../references/types";
import type { ThreadFile } from "../types";
import { attachmentWords } from "./attachments-messages";
import { ToolError } from "./errors";
import type { ThreadFileDownloader } from "./tools/create-freee-expense";

const MB = 1024 * 1024;
// The Messages API refuses an image over 5 MB once base64-encoded, which is 4/3 of the bytes.
const MAX_IMAGE_BYTES = Math.floor((5 * MB * 3) / 4);
const MAX_PDF_BYTES = 10 * MB;
const MAX_TEXT_BYTES = 512 * 1024;
// One turn's files are resent on every round of the turn, so their sum is bounded as well as each one.
const MAX_TURN_BYTES = 20 * MB;
const MAX_FILES = 10;
// Planner materials are stored as they are, so the limit is the Google reader's.
const MAX_REFERENCE_BYTES = 10 * MB;

const IMAGE_TYPES = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
]);
const TEXT_TYPES = new Set([
	"application/json",
	"application/xml",
	"application/x-yaml",
	"application/yaml",
	"application/x-ndjson",
]);

/** The files of a turn as the model is shown them. */
export interface TurnAttachments {
	/**
	 * Per file, in the order of the turn's files: `null` when its content is in {@link blocks}, or the reason, in
	 * the thread's language, it is not.
	 */
	unread: (string | null)[];
	/** The content blocks to put after the turn's text: a label naming the file's number, then its content. */
	blocks: Anthropic.Messages.ContentBlockParam[];
}

/**
 * Downloads the files attached to a turn's posts and turns those the model can read into content blocks: images
 * (PNG, JPEG, GIF, WebP) as image blocks, PDFs as document blocks, and text files as text documents. A file that
 * is of another kind, empty, too large, or cannot be downloaded is left out with the reason, and so are the files past
 * the turn's count or byte budget; nothing here throws.
 *
 * Used by `Conversation.reply` before the first Messages API call of a turn.
 *
 * @param downloader Downloads from the thread's platform (`threadFileDownloader`).
 * @param files The turn's files, numbered from 1 in this order in the turn message.
 * @param locale The thread's language, which the reasons a file was not read are in.
 * @returns Per file whether it was read or why not, and the content blocks of those read.
 */
export async function readAttachments(
	downloader: ThreadFileDownloader,
	files: readonly ThreadFile[],
	locale: Locale,
): Promise<TurnAttachments> {
	const words = attachmentWords(locale);
	const unread: (string | null)[] = [];
	const blocks: Anthropic.Messages.ContentBlockParam[] = [];
	let spent = 0;
	for (const [index, file] of files.entries()) {
		if (index >= MAX_FILES) {
			unread.push(words.tooMany(MAX_FILES));
			continue;
		}
		const left = MAX_TURN_BYTES - spent;
		if (file.size !== null && file.size > left) {
			unread.push(words.overTurnBudget);
			continue;
		}
		let downloaded: { bytes: Uint8Array; mimeType: string };
		try {
			downloaded = await downloader.download(file, {
				maxBytes: Math.min(MAX_PDF_BYTES, left),
				accept: (mimeType) => kindOf(mimeType) !== null,
			});
		} catch (error) {
			// A file that cannot be read must not cost the user the reply to the rest of the posts.
			if (!(error instanceof ThreadFileError)) {
				console.error(
					`reading ${file.name} for the conversation failed`,
					error,
				);
				unread.push(words.notFetched(file.name));
				continue;
			}
			unread.push(
				error.kind === "unsupported_type"
					? words.unreadableKind
					: error.message,
			);
			continue;
		}
		const { bytes, mimeType } = downloaded;
		const kind = kindOf(mimeType);
		const limit =
			kind === "image"
				? MAX_IMAGE_BYTES
				: kind === "text"
					? MAX_TEXT_BYTES
					: MAX_PDF_BYTES;
		if (kind === null || bytes.byteLength > limit) {
			unread.push(
				kind === null
					? words.unreadableKind
					: words.overLimit(formatLimit(limit)),
			);
			continue;
		}
		// The Messages API refuses an empty document or image, and the refusal would cost the turn its other files.
		if (
			bytes.byteLength === 0 ||
			(kind === "text" && new TextDecoder().decode(bytes).trim() === "")
		) {
			unread.push(words.empty);
			continue;
		}
		spent += bytes.byteLength;
		unread.push(null);
		blocks.push({ type: "text", text: `File ${index + 1}: ${file.name}` });
		blocks.push(contentBlock(kind, mimeType, bytes, file.name));
	}
	return { unread, blocks };
}

/**
 * Downloads the `number`-th (from 1) of a turn's files as a planner material, for `propose_plan`'s
 * `reference_files` and `fetch_reference`'s `file`. The original is kept as it is, under the file's URL on the
 * platform (`ThreadFile.url`) as its URL.
 *
 * @param downloader Downloads from the thread's platform (`threadFileDownloader`).
 * @param files The turn's files (`ToolContext.files`).
 * @param number The file's number in `<files>`, as the model passed it.
 * @param locale The thread's language, which the error's reason is in.
 * @returns The material to register with `ReferenceLedger.add`.
 * @throws {ToolError} When no file has that number, or the file cannot be downloaded or is over the limit; all
 *   but a number out of the turn's files are `final`.
 */
export async function attachmentSnapshot(
	downloader: ThreadFileDownloader,
	files: readonly ThreadFile[],
	number: number,
	locale: Locale,
): Promise<ReferenceSnapshot> {
	const file = Number.isInteger(number) ? files[number - 1] : undefined;
	if (file === undefined) {
		const words = attachmentWords(locale);
		if (files.length === 0) {
			throw new ToolError(words.noFiles, { final: true });
		}
		throw new ToolError(words.noSuchFile(number, files.length));
	}
	try {
		const downloaded = await downloader.download(file, {
			maxBytes: MAX_REFERENCE_BYTES,
			accept: () => true,
		});
		return {
			title: file.name,
			url: file.url,
			contentType: downloaded.mimeType,
			body: downloaded.bytes,
		};
	} catch (error) {
		if (error instanceof ThreadFileError) {
			throw new ToolError(error.message, { final: true });
		}
		throw error;
	}
}

type Kind = "image" | "pdf" | "text";

function kindOf(mimeType: string): Kind | null {
	if (IMAGE_TYPES.has(mimeType)) {
		return "image";
	}
	if (mimeType === "application/pdf") {
		return "pdf";
	}
	if (
		(mimeType.startsWith("text/") && mimeType !== "text/html") ||
		TEXT_TYPES.has(mimeType)
	) {
		return "text";
	}
	return null;
}

function contentBlock(
	kind: Kind,
	mimeType: string,
	bytes: Uint8Array,
	name: string,
): Anthropic.Messages.ContentBlockParam {
	const data = Buffer.from(bytes).toString("base64");
	switch (kind) {
		case "image":
			return {
				type: "image",
				source: {
					type: "base64",
					media_type:
						mimeType as Anthropic.Messages.Base64ImageSource["media_type"],
					data,
				},
			};
		case "pdf":
			return {
				type: "document",
				title: name,
				source: { type: "base64", media_type: "application/pdf", data },
			};
		case "text":
			return {
				type: "document",
				title: name,
				source: {
					type: "text",
					media_type: "text/plain",
					data: new TextDecoder().decode(bytes),
				},
			};
	}
}

function formatLimit(bytes: number): string {
	return bytes >= MB
		? `${Math.floor(bytes / MB)} MB`
		: `${Math.floor(bytes / 1024)} KB`;
}
