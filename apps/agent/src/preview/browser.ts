import puppeteer from "@cloudflare/puppeteer";
import type { PreviewBrowser } from "./shoot";

/** The `BROWSER` (Browser Rendering) binding, as `@cloudflare/puppeteer` takes it. */
export type BrowserRenderingBinding = Parameters<typeof puppeteer.launch>[0];

const VIEWPORT = { width: 1280, height: 800 };
const TIMEOUT_MS = 30_000;
// Long enough for a client-side sign-in to finish its requests, short enough that a page that keeps polling does
// not hold the session for the whole timeout.
const IDLE_MS = 500;

/**
 * Starts a Browser Rendering session through the `BROWSER` binding, for `shootPreview` to drive.
 *
 * Each tab has a 1280×800 window, and gives up a load or a wait after 30 seconds. A page counts as
 * loaded when the network has (nearly) settled; a page answering an error status does not open. Close the
 * returned browser when done, or the session holds a Browser Rendering slot until it times out.
 *
 * @throws If no session can be started (Browser Rendering is unavailable or its concurrency limit is reached).
 */
export async function launchPreviewBrowser(
	binding: BrowserRenderingBinding,
): Promise<PreviewBrowser> {
	const browser = await puppeteer.launch(binding);
	return {
		async newPage() {
			const page = await browser.newPage();
			page.setDefaultTimeout(TIMEOUT_MS);
			await page.setViewport(VIEWPORT);
			return {
				async open(url) {
					const response = await page.goto(url, {
						waitUntil: "networkidle2",
						timeout: TIMEOUT_MS,
					});
					if (response !== null && !response.ok()) {
						throw new Error(`${url} answered ${response.status()}`);
					}
					return page.url();
				},
				async fill(selector, value) {
					await page.waitForSelector(selector, { timeout: TIMEOUT_MS });
					await page.type(selector, value);
				},
				async submit(selector) {
					await page.waitForSelector(selector, { timeout: TIMEOUT_MS });
					await page.click(selector);
					// A form post navigates and a client-side sign-in does not, so waiting for a navigation would
					// stall on the latter; both are done once the network is idle.
					await page.waitForNetworkIdle({
						idleTime: IDLE_MS,
						timeout: TIMEOUT_MS,
					});
				},
				async screenshot() {
					const image = await page.screenshot({ fullPage: true, type: "png" });
					return new Uint8Array(image);
				},
				close: () => page.close(),
			};
		},
		close: () => browser.close(),
	};
}
