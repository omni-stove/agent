import { type BrowserWorker, connect, launch } from "@cloudflare/playwright";
import type { SitePage } from "./sites/types";

/** The `BROWSER` (Browser Run) binding, as `@cloudflare/playwright` takes it. */
export type BrowserRunBinding = BrowserWorker;

/**
 * A Browser Run session with the one tab errand works in. `playwrightBrowsers` gives one; tests give a fake.
 *
 * End it with {@link close} once done, or with {@link detach} to leave it running for a later {@link
 * BrowserLauncher.connect}; until either, it holds a Browser Run slot.
 */
export interface BrowserSession {
	/** The Browser Run session ID, for {@link BrowserLauncher.connect}. */
	readonly id: string;
	/** The tab. */
	readonly page: SitePage;
	/** Ends the session on Browser Run. */
	close(): Promise<void>;
	/** Lets go of the session without ending it; it stays up until its keep-alive runs out. */
	detach(): Promise<void>;
}

/** Starts and reattaches Browser Run sessions. */
export interface BrowserLauncher {
	/**
	 * Starts a session and opens its tab.
	 *
	 * @param options.keepAliveMs How long Browser Run keeps the session after the last command, so that it can be
	 *   detached and reattached: 10 seconds to 10 minutes. Browser Run's default (one minute) when left out.
	 * @throws If no session can be started (Browser Run is unavailable or its concurrency limit is reached).
	 */
	launch(options?: { keepAliveMs?: number }): Promise<BrowserSession>;
	/**
	 * Reattaches to the session `id` and to the tab it was left on.
	 *
	 * @throws If the session has ended (its keep-alive ran out, or it was closed) or has no tab.
	 */
	connect(id: string): Promise<BrowserSession>;
}

const VIEWPORT = { width: 1280, height: 800 };
const TIMEOUT_MS = 30_000;

/**
 * The {@link BrowserLauncher} over the `BROWSER` binding. Each tab is 1280×800 and gives up an action or a load
 * after 30 seconds.
 */
export function playwrightBrowsers(
	binding: BrowserRunBinding,
): BrowserLauncher {
	return {
		async launch(options) {
			const browser = await launch(
				binding,
				options?.keepAliveMs === undefined
					? undefined
					: { keep_alive: options.keepAliveMs },
			);
			try {
				// The default context is the browser's own, so its tabs outlive this connection and connect() finds
				// them again; a context made with newContext() goes away when the connection does.
				const context = browser.contexts()[0] ?? (await browser.newContext());
				const page = await context.newPage();
				await page.setViewportSize(VIEWPORT);
				page.setDefaultTimeout(TIMEOUT_MS);
				page.setDefaultNavigationTimeout(TIMEOUT_MS);
				return {
					id: browser.sessionId(),
					page,
					close: () => browser.close(),
					// Browser Run ends a session on close() and keeps it for keep_alive otherwise, so leaving the
					// connection to drop with the request is what keeps it.
					detach: async () => {},
				};
			} catch (error) {
				await browser.close().catch(() => {});
				throw error;
			}
		},
		async connect(id) {
			const browser = await connect(binding, id);
			const page = browser
				.contexts()
				.flatMap((context) => context.pages())
				.at(-1);
			if (page === undefined) {
				await browser.close().catch(() => {});
				throw new Error(`Browser Run session ${id} has no tab`);
			}
			page.setDefaultTimeout(TIMEOUT_MS);
			page.setDefaultNavigationTimeout(TIMEOUT_MS);
			return {
				id,
				page,
				close: () => browser.close(),
				detach: async () => {},
			};
		},
	};
}
