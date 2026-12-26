const ID = /^[A-Za-z0-9_-]+$/;
// Drive's folder and shared drive IDs are 19 characters or more, so that a folder's name given in place of its link
// ("Finance") is refused rather than looked up as an ID.
const BARE_ID = /^[A-Za-z0-9_-]{10,}$/;
// `/drive/u/1/folders/<id>` is the same folder opened in the browser's second Google account, and
// `/drive/mobile/folders/<id>` is how the phone app shares one.
const FOLDER_PATH = /^\/drive\/(?:u\/\d+\/)?(?:mobile\/)?folders\/([^/]+)/;

/**
 * Returns the Drive ID of the folder, or of the shared drive, that `text` links to: a
 * `https://drive.google.com/drive/folders/<id>` link (also with `/u/<n>` or `/mobile`, and with any query), a
 * `https://drive.google.com/open?id=<id>` link, or a bare ID of 10 characters or more.
 *
 * @returns `null` when `text` is none of them, as for a file's link or a search page.
 */
export function parseFolderLink(text: string): string | null {
	const trimmed = text.trim();
	if (BARE_ID.test(trimmed)) {
		return trimmed;
	}
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.hostname !== "drive.google.com") {
		return null;
	}
	const id =
		url.pathname === "/open"
			? url.searchParams.get("id")
			: FOLDER_PATH.exec(url.pathname)?.[1];
	return id !== null && id !== undefined && ID.test(id) ? id : null;
}

/** Returns the link that opens the folder or shared drive `folderId` in the browser. */
export function folderUrl(folderId: string): string {
	return `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;
}
