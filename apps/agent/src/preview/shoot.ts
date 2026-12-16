import type { PreviewLogin, RepoName } from "../types";
import { isLoginHost, PreviewLoginsError } from "./logins";
import type { PreviewTarget } from "./store";

/**
 * A tab of the browser that {@link shootPreview} drives. `launchPreviewBrowser` (./browser.ts) gives one over
 * Browser Rendering; tests give a fake.
 */
export interface PreviewPage {
	/**
	 * Opens `url` and waits for it to load.
	 *
	 * @returns The URL the tab ended up on, after redirects.
	 * @throws If the page does not load, or answers with an error status.
	 */
	open(url: string): Promise<string>;
	/** Types `value` into the element matched by the CSS `selector`. @throws If no element matches. */
	fill(selector: string, value: string): Promise<void>;
	/** Clicks the element matched by the CSS `selector` and waits for what it starts to settle. */
	submit(selector: string): Promise<void>;
	/** Takes a PNG of the whole page, beyond the viewport. */
	screenshot(): Promise<Uint8Array>;
	close(): Promise<void>;
}

/** A browser session whose tabs share cookies, so a sign-in in one tab holds in the next. */
export interface PreviewBrowser {
	newPage(): Promise<PreviewPage>;
	close(): Promise<void>;
}

/** The part of the `SNAPSHOTS` R2 bucket that {@link shootPreview} writes to. R2's bucket satisfies it. */
export interface PreviewBucket {
	put(
		key: string,
		value: Uint8Array,
		options: { httpMetadata: { contentType: string } },
	): Promise<unknown>;
}

/**
 * Why a page was not shot.
 *
 * - `outside`: its path is not a path on the preview (it leads to another origin, or does not start with `/`), or,
 *   signed in, it led to a host other than the sign-in's.
 * - `login`: signing in failed, or `PREVIEW_LOGINS` cannot be read; no page is shot then, since each would show
 *   the sign-in page.
 * - `browser`: no browser could be started.
 * - `open`: the page did not load, or could not be captured.
 * - `store`: the image could not be written to the bucket.
 */
export type PreviewShotFailure =
	| "outside"
	| "login"
	| "browser"
	| "open"
	| "store";

/**
 * Why a preview was shot signed out although its repo has a sign-in.
 *
 * - `no_host`: the sign-in was set before hosts were asked, so it has none.
 * - `not_https`: the preview's URL is not https on the default port.
 * - `other_host`: the preview's host is not the sign-in's.
 */
export type PreviewSignInSkip = "no_host" | "not_https" | "other_host";

/** What {@link shootPreview} did with each of a preview's paths. */
export interface PreviewShots {
	/** The pages shot, in the order asked, with the bucket key of each PNG. */
	images: { path: string; key: string }[];
	/** The pages that could not be shot, in the order asked. */
	failed: { path: string; reason: PreviewShotFailure }[];
	/** The pages past {@link MAX_PREVIEW_SHOTS}, which were not tried. */
	skipped: string[];
	/** Why the pages were shot signed out although the repo has a sign-in, or `null` if they were not. */
	signedOut: PreviewSignInSkip | null;
}

/** The most pages shot per preview: what fits in one Slack message, and bounds the Browser Rendering time. */
export const MAX_PREVIEW_SHOTS = 10;

/**
 * Shoots the full-page PNG of each of `target`'s paths on its preview, with Browser Rendering, and stores each in
 * the bucket at `previews/<repo>/<pr>/<sha>/<n>.png`, `n` being the path's position (from 1) among the paths
 * asked, duplicates removed.
 *
 * When `login` finds a sign-in for the repo and the preview's URL is https on the sign-in's `host`, it first opens
 * its `loginPath` on the preview, types each of its `fields` and presses `submit`, and then shoots only the pages
 * that stay on that host. Otherwise the pages are shot signed out, and `signedOut` tells why. The values are typed
 * only into a page on the preview's own origin, and are masked in whatever this logs; nothing returned carries them.
 *
 * A page that fails is reported in `failed` and the rest are still shot. Paths are tried in order and at most
 * {@link MAX_PREVIEW_SHOTS} of them. No browser is started when no path is on the preview.
 *
 * @param deps `launch` starts a browser session (closed before returning); `bucket` is the `SNAPSHOTS` bucket;
 *   `login` finds a repo's sign-in (`PreviewLoginStore.find`); without it, previews are shot signed out.
 * @returns What became of each path. Never throws: every failure is reported per path.
 * @feature preview_login
 */
export async function shootPreview(
	deps: {
		launch: () => Promise<PreviewBrowser>;
		bucket: PreviewBucket;
		login?: (repo: RepoName) => Promise<PreviewLogin | null>;
	},
	target: PreviewTarget,
): Promise<PreviewShots> {
	const label = `preview of ${target.repo}#${target.prNumber} at ${target.sha}`;
	const paths = [...new Set(target.paths)];
	const shots: PreviewShots = {
		images: [],
		failed: [],
		skipped: paths.slice(MAX_PREVIEW_SHOTS),
		signedOut: null,
	};
	const pages: { path: string; url: string; key: string }[] = [];
	for (const [index, path] of paths.slice(0, MAX_PREVIEW_SHOTS).entries()) {
		const url = urlOnPreview(target.environmentUrl, path);
		if (url === null) {
			console.warn(`${label}: ${JSON.stringify(path)} is not on the preview`);
			shots.failed.push({ path, reason: "outside" });
			continue;
		}
		pages.push({
			path,
			url,
			key: `previews/${target.repo}/${target.prNumber}/${target.sha}/${index + 1}.png`,
		});
	}
	if (pages.length === 0) {
		return shots;
	}
	const failAll = (reason: PreviewShotFailure) => {
		shots.failed.push(...pages.map(({ path }) => ({ path, reason })));
		shots.failed.sort((a, b) => paths.indexOf(a.path) - paths.indexOf(b.path));
		return shots;
	};

	let login: PreviewLogin | null;
	try {
		login = (await deps.login?.(target.repo)) ?? null;
	} catch (error) {
		console.error(
			`${label}: could not read the sign-in`,
			error instanceof PreviewLoginsError ? error.message : redact(error, []),
		);
		return failAll("login");
	}
	if (login !== null) {
		shots.signedOut = signInSkip(login, target.environmentUrl);
		if (shots.signedOut !== null) {
			console.warn(
				`${label}: shooting signed out, as the sign-in is not for it (${shots.signedOut})`,
			);
			login = null;
		}
	}
	const secrets = login === null ? [] : Object.values(login.fields);
	const describe = (error: unknown) => redact(error, secrets);

	let browser: PreviewBrowser;
	try {
		browser = await deps.launch();
	} catch (error) {
		console.error(`${label}: could not start a browser`, describe(error));
		return failAll("browser");
	}
	try {
		const host = login?.host ?? null;
		if (login !== null) {
			try {
				await signIn(browser, login, new URL(target.environmentUrl).origin);
			} catch (error) {
				console.error(`${label}: could not sign in`, describe(error));
				return failAll("login");
			}
		}
		for (const page of pages) {
			let png: Uint8Array | null;
			try {
				png = await capture(browser, page.url, (landed) =>
					host === null ? true : isLoginHost(host, landed),
				);
			} catch (error) {
				console.warn(`${label}: could not shoot ${page.path}`, describe(error));
				shots.failed.push({ path: page.path, reason: "open" });
				continue;
			}
			if (png === null) {
				console.warn(
					`${label}: ${page.path} led off the sign-in's host, so it is not shot`,
				);
				shots.failed.push({ path: page.path, reason: "outside" });
				continue;
			}
			try {
				await deps.bucket.put(page.key, png, {
					httpMetadata: { contentType: "image/png" },
				});
			} catch (error) {
				console.warn(`${label}: could not store ${page.key}`, describe(error));
				shots.failed.push({ path: page.path, reason: "store" });
				continue;
			}
			shots.images.push({ path: page.path, key: page.key });
		}
		return shots;
	} finally {
		await browser.close().catch((error: unknown) => {
			console.warn(`${label}: could not close the browser`, describe(error));
		});
	}
}

/**
 * Resolves `path` on the preview at `environmentUrl`, or returns `null` when it does not stay on its origin: the
 * paths come from a workflow's result, and the browser may carry the preview's session.
 */
function urlOnPreview(environmentUrl: string, path: string): string | null {
	if (!path.startsWith("/")) {
		return null;
	}
	try {
		const base = new URL(environmentUrl);
		const url = new URL(path, base);
		return url.origin === base.origin ? url.href : null;
	} catch {
		return null;
	}
}

function signInSkip(
	login: PreviewLogin,
	environmentUrl: string,
): PreviewSignInSkip | null {
	if (login.host === null) {
		return "no_host";
	}
	const url = new URL(environmentUrl);
	if (url.protocol !== "https:" || url.port !== "") {
		return "not_https";
	}
	return isLoginHost(login.host, environmentUrl) ? null : "other_host";
}

async function signIn(
	browser: PreviewBrowser,
	login: PreviewLogin,
	origin: string,
): Promise<void> {
	const page = await browser.newPage();
	try {
		const landed = await page.open(new URL(login.loginPath, origin).href);
		// The sign-in page may redirect to an identity provider; the credentials are for the preview only.
		if (new URL(landed).origin !== origin) {
			throw new Error(`the sign-in page led to ${new URL(landed).origin}`);
		}
		for (const [selector, value] of Object.entries(login.fields)) {
			await page.fill(selector, value);
		}
		await page.submit(login.submit);
	} finally {
		await page.close().catch(() => undefined);
	}
}

/** @returns The PNG, or `null` when the page ended up on a URL `allowed` refuses, which is then not shot. */
async function capture(
	browser: PreviewBrowser,
	url: string,
	allowed: (landed: string) => boolean,
): Promise<Uint8Array | null> {
	const page = await browser.newPage();
	try {
		const landed = await page.open(url);
		return allowed(landed) ? await page.screenshot() : null;
	} finally {
		await page.close().catch(() => undefined);
	}
}

/**
 * Describes `error` for a log line with each of `secrets` masked, also in its URL-encoded forms, since a browser's
 * error may quote a URL a form was sent to.
 */
function redact(error: unknown, secrets: readonly string[]): string {
	let text =
		error instanceof Error ? `${error.name}: ${error.message}` : String(error);
	const forms = secrets
		.filter((secret) => secret !== "")
		.flatMap((secret) => [
			secret,
			encodeURIComponent(secret),
			new URLSearchParams({ s: secret }).toString().slice(2),
		])
		.sort((a, b) => b.length - a.length);
	for (const form of forms) {
		text = text.split(form).join("[redacted]");
	}
	return text;
}
