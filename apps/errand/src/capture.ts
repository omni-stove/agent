import type { ErrandLocale, PngBytes } from "@agent/errand-contract";
import type { BrowserLauncher, BrowserSession } from "./browser";
import { LocalizedError } from "./messages";
import type { SitePage } from "./sites/types";

/**
 * Takes a PNG of the whole of `page`.
 *
 * @throws If it cannot be captured (the tab crashed, the session ended).
 */
export async function capture(page: SitePage): Promise<PngBytes> {
	const png = await page.screenshot({ type: "png", fullPage: true });
	return new Uint8Array(png);
}

/**
 * {@link capture}, for a result that reports where an operation stopped and can go without an image.
 *
 * @returns The PNG, or `null` when there is no page or it cannot be captured.
 */
export async function captureQuietly(
	page: SitePage | null | undefined,
): Promise<PngBytes | null> {
	if (!page) {
		return null;
	}
	try {
		return await capture(page);
	} catch {
		return null;
	}
}

/** Ends `session` if there is one, ignoring a session that has already gone. */
export async function closeQuietly(
	session: BrowserSession | null | undefined,
): Promise<void> {
	if (!session) {
		return;
	}
	try {
		await session.close();
	} catch (error) {
		console.warn(`errand: could not close session ${session.id}`, error);
	}
}

/** Reattaches to the kept session `id` and ends it, ignoring a session that has already gone. */
export async function closeRemoteQuietly(
	browsers: BrowserLauncher,
	id: string,
): Promise<void> {
	let session: BrowserSession;
	try {
		session = await browsers.connect(id);
	} catch {
		return;
	}
	await closeQuietly(session);
}

/**
 * The message of `error`, for a `reason` a person reads in `locale`. A {@link LocalizedError} is written in
 * `locale`; any other error (Playwright's, Browser Run's) keeps its own message.
 */
export function describeError(error: unknown, locale: ErrandLocale): string {
	if (error instanceof LocalizedError) {
		return error.textIn(locale);
	}
	return error instanceof Error ? error.message : String(error);
}
