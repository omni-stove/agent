import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { ChatUser, Env } from "../types";
import { CALENDAR_FREEBUSY_SCOPE } from "./calendar";
import { CALENDAR_EVENTS_SCOPE } from "./calendar-events";
import { CALENDAR_LIST_SCOPE } from "./calendar-list";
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
 * `drive.file`'s reach), and, for a
 * booking, searching Gmail for the site's confirmation mail (`gmail.readonly`) and adding the booking to and
 * removing it from the primary calendar (`calendar.events`), and, before a reminder is sent, reading when the
 * account is busy (`calendar.freebusy`) to hold it while they are away. Gmail is also read to find a mail to answer,
 * and a reply to it is saved as a draft, never sent (`gmail.compose`). `calendar.events` also reads the events for
 * `list_calendar_events` and the morning agenda, and creates, changes, deletes and answers the events the user
 * confirms on a card (`change_calendar_event`); which calendars the user shows is read (`calendar.calendarlist.readonly`)
 * so that their shared calendars' events are read too, and their Google Tasks are read and written
 * (`list_tasks`, `change_task` and the to-dos of the morning agenda; `tasks`). A link made before a scope was added
 * lacks it until the user links again.
 */
export const GOOGLE_SCOPES = [
	"openid",
	"email",
	DRIVE_SCOPE,
	SHEETS_SCOPE,
	DRIVE_FILE_SCOPE,
	DOCUMENTS_SCOPE,
	GMAIL_READONLY_SCOPE,
	GMAIL_COMPOSE_SCOPE,
	CALENDAR_EVENTS_SCOPE,
	CALENDAR_FREEBUSY_SCOPE,
	CALENDAR_LIST_SCOPE,
	TASKS_SCOPE,
];

// Google lets the user uncheck scopes on the consent screen; without these the link could read nothing.
// The others are not among them so that a user who unchecks one keeps reading: creating a file then fails with a
// reason that asks them to link again (as does adding to a document), and a booking skips its mail check and calendar event and says the same, as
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
}

type AppContext = Context<{ Bindings: Env }>;

/**
 * The routes with which a user links their Google account, opened from the link of `googleConnectUrl`. They need
 * no GitHub registration; the link is sent only to a user whose membership was checked:
 *
 * - `GET /oauth/google/start?state=…` checks the signed `state` and redirects to Google's consent screen for
 *   {@link GOOGLE_SCOPES}, offline (to get a refresh token), always asking for consent (so that a refresh token
 *   is returned even to a user who linked before), with PKCE (S256).
 * - `GET /oauth/google/callback` exchanges the code, and stores the account's address and the encrypted refresh
 *   token for the user in `state` (`D1GoogleCredentials.save`), replacing an earlier link. It answers an HTML
 *   page telling the user to go back to the thread, in the thread's language that `state` carries.
 *
 * Both answer HTML for a browser. A malformed, tampered or expired `state` (10 minutes) is 400, as are a consent
 * the user declined, missing scopes, a code Google no longer accepts, and a callback opened in another browser
 * than the start. Google failing is 502, and unset Google secrets 500. Mount
 * it with `app.route("/", googleOAuth())`; register `<origin>/oauth/google/callback` as the OAuth client's
 * redirect URI.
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
		const checked = await checkState(c, setup.keys, now());
		if (!checked.ok) {
			return checked.response;
		}
		// The link may have been opened late in its 10 minutes; the consent screen gets its own 10 from here.
		const state = await signState(
			setup.keys,
			checked.user,
			now(),
			checked.locale,
		);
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
		return c.redirect(authorize.href, 302);
	});

	app.get(GOOGLE_OAUTH_CALLBACK_PATH, async (c) => {
		const setup = await googleSetup(c);
		if (!setup.ok) {
			return setup.response;
		}
		const checked = await checkState(c, setup.keys, now());
		if (!checked.ok) {
			return checked.response;
		}
		const { user, locale } = checked;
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
		return page(c, 200, words.linked, locale);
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
	now: number,
): Promise<
	| { ok: true; user: ChatUser; locale: Locale }
	| { ok: false; response: Response }
> {
	const verified = await verifyState(keys, c.req.query("state") ?? "", now);
	if (verified.ok) {
		const { platform, userId, locale } = verified.state;
		return { ok: true, user: { platform, userId }, locale };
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

/** Answers `message` as an HTML page in `locale`: the language of the thread the link was sent to, when known. */
function page(
	c: AppContext,
	status: 200 | 400 | 500 | 502,
	message: string,
	locale: Locale,
): Response {
	c.header("Cache-Control", "no-store");
	// The callback's URL carries the code and state, which must not leak to anything the page could load.
	c.header("Referrer-Policy", "no-referrer");
	c.header("Content-Security-Policy", "default-src 'none'");
	return c.html(
		`<!doctype html>
<html lang="${locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(googleWords(locale).pageTitle)}</title></head>
<body><p>${escapeHtml(message)}</p></body>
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
