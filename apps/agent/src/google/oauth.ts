import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { PLATFORM_NAMES } from "../settings/messages";
import type { ChatUser, Env } from "../types";
import { CALENDAR_FREEBUSY_SCOPE } from "./calendar";
import { CALENDAR_EVENTS_SCOPE } from "./calendar-events";
import { CALENDAR_LIST_SCOPE } from "./calendar-list";
import {
	postedFromOwnPage,
	readConnectLink,
	useConnectLink,
} from "./connect-links";
import { D1GoogleCredentials } from "./credentials";
import { DOCUMENTS_SCOPE } from "./docs-append";
import { GMAIL_READONLY_SCOPE } from "./gmail";
import { GMAIL_COMPOSE_SCOPE } from "./gmail-drafts";
import {
	encodeBase64Url,
	type GoogleConfig,
	type GoogleKeys,
	googleConfig,
	importGoogleKeys,
	STATE_LIFETIME_MS,
	signState,
	verifyState,
} from "./keys";
import { GOOGLE_OAUTH_CALLBACK_PATH, GOOGLE_OAUTH_START_PATH } from "./link";
import { googleWords } from "./messages";
import { SPREADSHEETS_SCOPE } from "./sheets-append";
import { TASKS_SCOPE } from "./tasks";
import {
	type ExchangedCode,
	GoogleTokenEndpoint,
	GoogleTokenError,
} from "./token-endpoint";

/** Google's consent screen. */
export const GOOGLE_AUTHORIZE_URL =
	"https://accounts.google.com/o/oauth2/v2/auth";

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/**
 * The scopes asked for: the account's address, reading Drive files and spreadsheets, creating Docs, Sheets and
 * Slides files in the account's Drive (`drive.file`, which reaches only the files the agent created), adding to the
 * end of a Google Docs file the user names (`documents`, since a file the agent did not create is out of
 * `drive.file`'s reach), adding rows to a Google Sheets file the user names (`spreadsheets`, for the same reason), and,
 * for a booking, searching Gmail for the site's confirmation mail (`gmail.readonly`) and adding the booking to and
 * removing it from the primary calendar (`calendar.events`), and, before a reminder is sent, reading when the
 * account is busy (`calendar.freebusy`) to hold it while they are away. Gmail is also read to find a mail to answer,
 * and a reply to it is saved as a draft, never sent (`gmail.compose`). `calendar.events` also reads the events for
 * the `calendar` tool's `list` and the morning agenda, and creates, changes, deletes and answers the events the user
 * confirms on a card (its `create`, `update`, `delete` and `respond`); which calendars the user shows is read (`calendar.calendarlist.readonly`)
 * so that their shared calendars' events are read too, and their Google Tasks are read and written
 * (`task` and the to-dos of the morning agenda; `tasks`). A link made before a scope was added
 * lacks it until the user links again.
 */
export const GOOGLE_SCOPES = [
	"openid",
	"email",
	DRIVE_SCOPE,
	SHEETS_SCOPE,
	DRIVE_FILE_SCOPE,
	DOCUMENTS_SCOPE,
	SPREADSHEETS_SCOPE,
	GMAIL_READONLY_SCOPE,
	GMAIL_COMPOSE_SCOPE,
	CALENDAR_EVENTS_SCOPE,
	CALENDAR_FREEBUSY_SCOPE,
	CALENDAR_LIST_SCOPE,
	TASKS_SCOPE,
];

// Google lets the user uncheck scopes on the consent screen; without these the link could read nothing.
// The others are not among them so that a user who unchecks one keeps reading: creating a file then fails with a
// reason that asks them to link again (as does adding to a document or a spreadsheet), and a booking skips its mail check and calendar event and says the same, as
// do a Gmail draft, a calendar change and a to-do.
const REQUIRED_SCOPES = [DRIVE_SCOPE, SHEETS_SCOPE];

// The PKCE verifier must not travel with the code through the redirect, or whoever intercepts the redirect
// could redeem the code; a cookie scoped to the callback keeps it in the browser that started.
const VERIFIER_COOKIE = "google_oauth_verifier";

// The language of a page answered before a valid state, which carries the thread's language, has been read.
const UNKNOWN_LOCALE = DEFAULT_LOCALE;

/** What the OAuth routes reach besides the Worker's environment. */
export interface GoogleOAuthDeps {
	/** For the token endpoint; defaults to the global `fetch`. Tests pass a fake Google. */
	fetch?: typeof fetch;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
	/**
	 * Told after the callback stored `user`'s link, after the response, so that what waits for the link (a checklist's
	 * step) goes on without waiting for a sweep. A failure is logged; the link stays.
	 */
	linked?: (env: Env, user: ChatUser) => Promise<void>;
}

type AppContext = Context<{ Bindings: Env }>;

/**
 * The routes with which a user links their Google account, opened from the link of `googleConnectUrl`. They need
 * no GitHub registration; the link is sent only to a user whose membership was checked:
 *
 * - `GET /oauth/google/start?state=…` checks the signed `state` and that its link in `connect_links` has not been
 *   used, and answers a page saying whose chat account (platform and name) the Google account chosen next is
 *   linked to, with a button that posts the `state` back.
 * - `POST /oauth/google/start` (the button, from the agent's own page only) uses the link up and redirects to
 *   Google's consent screen for {@link GOOGLE_SCOPES}, offline (to get a refresh token), always asking for consent
 *   (so that a refresh token is returned even to a user who linked before), with PKCE (S256).
 * - `GET /oauth/google/callback` exchanges the code, and stores the account's address and the encrypted refresh
 *   token for the user in `state` (`D1GoogleCredentials.save`), replacing an earlier link, and tells
 *   `deps.linked` after the response. It answers an HTML
 *   page naming the chat account and the Google address linked and telling the user to go back to the thread, in
 *   the thread's language that `state` carries.
 *
 * All answer HTML for a browser. A malformed, tampered or expired `state` (10 minutes), a link without an ID or
 * already used, a consent the user declined, missing scopes, a code Google no longer accepts, and a callback opened
 * in another browser than the start are 400; a button posted from another site is 403. Google failing is 502, and
 * unset Google secrets 500. Mount it with `app.route("/", googleOAuth())`; register
 * `<origin>/oauth/google/callback` as the OAuth client's redirect URI.
 */
export function googleOAuth(deps: GoogleOAuthDeps = {}): Hono<{
	Bindings: Env;
}> {
	const app = new Hono<{ Bindings: Env }>();
	const now = deps.now ?? Date.now;

	app.get(GOOGLE_OAUTH_START_PATH, async (c) => {
		const setup = await googleSetup(c);
		if (!setup.ok) {
			return setup.response;
		}
		const value = c.req.query("state") ?? "";
		const checked = await checkState(c, setup.keys, value, now());
		if (!checked.ok) {
			return checked.response;
		}
		const { user, locale, link } = checked;
		const words = googleWords(locale);
		// Only read here: a link preview fetched by the chat platform must not use the link up.
		const found =
			link === undefined
				? null
				: await readConnectLink(c.env.DB, "google", link, user, now());
		if (found === null) {
			return page(c, 400, words.linkInvalid, locale);
		}
		if (found.used) {
			return page(c, 400, words.linkUsed, locale);
		}
		return page(
			c,
			200,
			words.confirm(
				PLATFORM_NAMES[user.platform],
				found.userName ?? user.userId,
			),
			locale,
			{
				state: value,
				button: words.proceed,
				next: new URL(GOOGLE_AUTHORIZE_URL).origin,
			},
		);
	});

	app.post(GOOGLE_OAUTH_START_PATH, async (c) => {
		const setup = await googleSetup(c);
		if (!setup.ok) {
			return setup.response;
		}
		if (!postedFromOwnPage(c.req.raw)) {
			return page(
				c,
				403,
				googleWords(UNKNOWN_LOCALE).linkInvalid,
				UNKNOWN_LOCALE,
			);
		}
		const form = await c.req.parseBody();
		const checked = await checkState(
			c,
			setup.keys,
			typeof form.state === "string" ? form.state : "",
			now(),
		);
		if (!checked.ok) {
			return checked.response;
		}
		const { user, locale, link } = checked;
		const words = googleWords(locale);
		if (link === undefined) {
			return page(c, 400, words.linkInvalid, locale);
		}
		const used = await useConnectLink(c.env.DB, "google", link, user, now());
		if (used === null) {
			return page(c, 400, words.linkUsed, locale);
		}
		// The page may have been left open late in the link's 10 minutes; the consent screen gets its own 10 from here.
		const state = await signState(setup.keys, user, now(), locale, link);
		const verifier = encodeBase64Url(
			crypto.getRandomValues(new Uint8Array(32)),
		);
		const challenge = encodeBase64Url(
			new Uint8Array(
				await crypto.subtle.digest(
					"SHA-256",
					new TextEncoder().encode(verifier),
				),
			),
		);
		setCookie(c, VERIFIER_COOKIE, verifier, {
			path: GOOGLE_OAUTH_CALLBACK_PATH,
			httpOnly: true,
			secure: true,
			// Lax, not Strict: the callback is a navigation from accounts.google.com.
			sameSite: "Lax",
			maxAge: STATE_LIFETIME_MS / 1000,
		});
		const authorize = new URL(GOOGLE_AUTHORIZE_URL);
		authorize.search = new URLSearchParams({
			client_id: setup.config.clientId,
			redirect_uri: callbackUrl(c),
			response_type: "code",
			scope: GOOGLE_SCOPES.join(" "),
			access_type: "offline",
			prompt: "consent",
			state,
			code_challenge: challenge,
			code_challenge_method: "S256",
		}).toString();
		c.header("Cache-Control", "no-store");
		c.header("Referrer-Policy", "no-referrer");
		return c.redirect(authorize.href, 303);
	});

	app.get(GOOGLE_OAUTH_CALLBACK_PATH, async (c) => {
		const setup = await googleSetup(c);
		if (!setup.ok) {
			return setup.response;
		}
		const checked = await checkState(
			c,
			setup.keys,
			c.req.query("state") ?? "",
			now(),
		);
		if (!checked.ok) {
			return checked.response;
		}
		const { user, locale, link } = checked;
		const words = googleWords(locale);
		const verifier = getCookie(c, VERIFIER_COOKIE);
		deleteCookie(c, VERIFIER_COOKIE, {
			path: GOOGLE_OAUTH_CALLBACK_PATH,
			secure: true,
		});
		const denied = c.req.query("error");
		if (denied !== undefined) {
			return page(
				c,
				400,
				denied === "access_denied" ? words.declined : words.failed(denied),
				locale,
			);
		}
		const code = c.req.query("code") ?? "";
		if (code === "") {
			return page(c, 400, words.noCode, locale);
		}
		if (verifier === undefined || verifier === "") {
			return page(c, 400, words.otherBrowser, locale);
		}
		const endpoint = new GoogleTokenEndpoint(setup.config, {
			fetch: deps.fetch,
		});
		let exchanged: ExchangedCode;
		try {
			exchanged = await endpoint.exchangeCode({
				code,
				codeVerifier: verifier,
				redirectUri: callbackUrl(c),
			});
		} catch (error) {
			if (!(error instanceof GoogleTokenError)) {
				throw error;
			}
			if (error.kind === "invalid_grant") {
				return page(c, 400, words.codeExpired, locale);
			}
			console.error("exchanging a Google authorization code failed", error);
			return page(
				c,
				502,
				error.kind === "unavailable"
					? words.exchangeUnavailable
					: words.exchangeRefused,
				locale,
			);
		}
		const granted = new Set(exchanged.scopes.split(" "));
		if (!REQUIRED_SCOPES.every((scope) => granted.has(scope))) {
			return page(c, 400, words.scopesMissing, locale);
		}
		const credentials = new D1GoogleCredentials({
			db: c.env.DB,
			keys: setup.keys,
			endpoint,
			now,
			locale: () => locale,
		});
		await credentials.save({
			user,
			googleEmail: exchanged.email,
			refreshToken: exchanged.refreshToken,
			scopes: exchanged.scopes,
		});
		if (deps.linked !== undefined) {
			const told = deps.linked(c.env, user).catch((error: unknown) => {
				console.error(
					`what waits for the Google link of ${user.userId} could not be told`,
					error,
				);
			});
			try {
				c.executionCtx.waitUntil(told);
			} catch {
				// Hono throws when the request has no ExecutionContext, as under Node in tests; the promise still runs.
			}
		}
		const found =
			link === undefined
				? null
				: await readConnectLink(c.env.DB, "google", link, user, now());
		return page(
			c,
			200,
			words.linked(
				PLATFORM_NAMES[user.platform],
				found?.userName ?? user.userId,
				exchanged.email,
			),
			locale,
		);
	});

	return app;
}

type Setup =
	| { ok: true; config: GoogleConfig; keys: GoogleKeys }
	| { ok: false; response: Response };

async function googleSetup(c: AppContext): Promise<Setup> {
	const config = googleConfig(c.env);
	if (config === null) {
		console.error(
			"GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET or GOOGLE_TOKEN_KEY is not set; refusing Google linking",
		);
		return {
			ok: false,
			response: page(
				c,
				500,
				googleWords(UNKNOWN_LOCALE).pageNotConfigured,
				UNKNOWN_LOCALE,
			),
		};
	}
	try {
		return { ok: true, config, keys: await importGoogleKeys(config.tokenKey) };
	} catch (error) {
		console.error("GOOGLE_TOKEN_KEY cannot be used", error);
		return {
			ok: false,
			response: page(
				c,
				500,
				googleWords(UNKNOWN_LOCALE).pageMisconfigured,
				UNKNOWN_LOCALE,
			),
		};
	}
}

async function checkState(
	c: AppContext,
	keys: GoogleKeys,
	value: string,
	now: number,
): Promise<
	| { ok: true; user: ChatUser; locale: Locale; link: string | undefined }
	| { ok: false; response: Response }
> {
	const verified = await verifyState(keys, value, now);
	if (verified.ok) {
		const { platform, userId, locale, link } = verified.state;
		return { ok: true, user: { platform, userId }, locale, link };
	}
	const words = googleWords(UNKNOWN_LOCALE);
	return {
		ok: false,
		response: page(
			c,
			400,
			verified.reason === "expired" ? words.linkExpired : words.linkInvalid,
			UNKNOWN_LOCALE,
		),
	};
}

// Derived from the request rather than configured, so that the start and the code exchange use the same URI.
function callbackUrl(c: AppContext): string {
	return new URL(GOOGLE_OAUTH_CALLBACK_PATH, c.req.url).href;
}

/**
 * Answers `message` as an HTML page in `locale`: the language of the thread the link was sent to, when known.
 *
 * @param button Adds a button that posts `state` to {@link GOOGLE_OAUTH_START_PATH}, which redirects to `next`
 *   (an origin).
 */
function page(
	c: AppContext,
	status: 200 | 400 | 403 | 500 | 502,
	message: string,
	locale: Locale,
	button?: { state: string; button: string; next: string },
): Response {
	c.header("Cache-Control", "no-store");
	// The URLs carry the code and state, which must not leak to anything the page could load. The page with the
	// button sends its own origin, by which the post is told apart from one by another site.
	c.header(
		"Referrer-Policy",
		button === undefined ? "no-referrer" : "same-origin",
	);
	c.header(
		"Content-Security-Policy",
		button === undefined
			? "default-src 'none'"
			: `default-src 'none'; form-action 'self' ${button.next}`,
	);
	const form =
		button === undefined
			? ""
			: `
<form method="post" action="${GOOGLE_OAUTH_START_PATH}"><input type="hidden" name="state" value="${escapeHtml(button.state)}"><button type="submit">${escapeHtml(button.button)}</button></form>`;
	return c.html(
		`<!doctype html>
<html lang="${locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(googleWords(locale).pageTitle)}</title></head>
<body><p>${escapeHtml(message)}</p>${form}</body>
</html>`,
		status,
	);
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}
