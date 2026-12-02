import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { STATE_LIFETIME_MS, signState, verifyState } from "../google/keys";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { ChatUser, Env } from "../types";
import { FreeeAccounting, FreeeApiError, type FreeeUser } from "./accounting";
import { D1FreeeCredentials } from "./credentials";
import {
	type FreeeConfig,
	type FreeeKeys,
	freeeConfig,
	importFreeeKeys,
} from "./keys";
import { FREEE_OAUTH_CALLBACK_PATH, FREEE_OAUTH_START_PATH } from "./link";
import { freeeWords } from "./messages";
import {
	FreeeTokenEndpoint,
	FreeeTokenError,
	type FreeeTokens,
} from "./token-endpoint";

/** freee's consent screen. */
export const FREEE_AUTHORIZE_URL =
	"https://accounts.secure.freee.co.jp/public_api/authorize";

// freee documents no PKCE, so the browser that started is told apart by the state it was given, kept in a cookie
// scoped to the callback: a code redirected to another browser arrives without it.
const STATE_COOKIE = "freee_oauth_state";

// The language of a page answered before a valid state, which carries the thread's language, has been read.
const UNKNOWN_LOCALE = DEFAULT_LOCALE;

/** What the OAuth routes reach besides the Worker's environment. */
export interface FreeeOAuthDeps {
	/** For the token endpoint and `users/me`; defaults to the global `fetch`. Tests pass a fake freee. */
	fetch?: typeof fetch;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

type AppContext = Context<{ Bindings: Env }>;

/**
 * The routes with which a user links their freee account, opened from the link of `freeeConnectUrl`. They need no
 * GitHub registration; the link is sent only to a user whose membership was checked:
 *
 * - `GET /oauth/freee/start?state=…` checks the signed `state` and redirects to freee's consent screen with
 *   `prompt=select_company`, so that the user picks the one company (事業所) the link files to.
 * - `GET /oauth/freee/callback` exchanges the code, reads the user's freee account and the chosen company's
 *   name (`users/me`), and stores them with the encrypted tokens for the user in `state`
 *   (`D1FreeeCredentials.save`), replacing an earlier link. It answers an HTML page telling the user to go back
 *   to the thread, in the thread's language that `state` carries.
 *
 * Both answer HTML for a browser. A malformed, tampered or expired `state` (10 minutes) is 400, as are a consent
 * the user declined, a code freee no longer accepts, no company chosen, and a callback opened in another browser
 * than the start. freee failing is 502, and unset freee secrets 500. Mount it
 * with `app.route("/", freeeOAuth())`; register `<origin>/oauth/freee/callback` as the freee app's callback URL.
 */
export function freeeOAuth(deps: FreeeOAuthDeps = {}): Hono<{
	Bindings: Env;
}> {
	const app = new Hono<{ Bindings: Env }>();
	const now = deps.now ?? Date.now;

	app.get(FREEE_OAUTH_START_PATH, async (c) => {
		const setup = await freeeSetup(c);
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
		setCookie(c, STATE_COOKIE, state, {
			path: FREEE_OAUTH_CALLBACK_PATH,
			httpOnly: true,
			secure: true,
			// Lax, not Strict: the callback is a navigation from accounts.secure.freee.co.jp.
			sameSite: "Lax",
			maxAge: STATE_LIFETIME_MS / 1000,
		});
		const authorize = new URL(FREEE_AUTHORIZE_URL);
		authorize.search = new URLSearchParams({
			client_id: setup.config.clientId,
			redirect_uri: callbackUrl(c),
			response_type: "code",
			prompt: "select_company",
			state,
		}).toString();
		c.header("Cache-Control", "no-store");
		return c.redirect(authorize.href, 302);
	});

	app.get(FREEE_OAUTH_CALLBACK_PATH, async (c) => {
		const setup = await freeeSetup(c);
		if (!setup.ok) {
			return setup.response;
		}
		const checked = await checkState(c, setup.keys, now());
		if (!checked.ok) {
			return checked.response;
		}
		const { user, locale } = checked;
		const words = freeeWords(locale);
		const started = getCookie(c, STATE_COOKIE);
		deleteCookie(c, STATE_COOKIE, {
			path: FREEE_OAUTH_CALLBACK_PATH,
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
		if (started === undefined || started !== c.req.query("state")) {
			return page(c, 400, words.otherBrowser, locale);
		}
		const endpoint = new FreeeTokenEndpoint(setup.config, {
			fetch: deps.fetch,
		});
		let tokens: FreeeTokens;
		try {
			tokens = await endpoint.exchangeCode({
				code,
				redirectUri: callbackUrl(c),
			});
		} catch (error) {
			if (!(error instanceof FreeeTokenError)) {
				throw error;
			}
			if (error.kind === "invalid_grant") {
				return page(c, 400, words.codeExpired, locale);
			}
			console.error("exchanging a freee authorization code failed", error);
			return page(
				c,
				502,
				error.kind === "unavailable"
					? words.exchangeUnavailable
					: words.exchangeRefused,
				locale,
			);
		}
		let me: FreeeUser;
		try {
			me = await new FreeeAccounting({ fetch: deps.fetch }).me(
				tokens.accessToken,
			);
		} catch (error) {
			if (!(error instanceof FreeeApiError)) {
				throw error;
			}
			console.error("reading the linked freee user failed", error);
			return page(c, 502, words.meUnavailable, locale);
		}
		const company = chosenCompany(tokens.companyId, me, locale);
		if (company === null) {
			return page(c, 400, words.noCompany, locale);
		}
		const credentials = new D1FreeeCredentials({
			db: c.env.DB,
			keys: setup.keys,
			endpoint,
			now,
			locale: () => locale,
		});
		await credentials.save({
			user,
			freeeUserId: me.id,
			freeeEmail: me.email,
			companyId: company.id,
			companyName: company.displayName,
			tokens,
		});
		return page(c, 200, words.linked(company.displayName), locale);
	});

	return app;
}

/**
 * The company the token is bound to: the one picked on the consent screen, or the user's only company when freee
 * named none. Its name comes from `users/me`, or stands as its ID, in `locale`, when the user's list lacks it.
 */
function chosenCompany(
	companyId: number | null,
	me: FreeeUser,
	locale: Locale,
): { id: number; displayName: string } | null {
	if (companyId === null) {
		return me.companies.length === 1 ? (me.companies[0] ?? null) : null;
	}
	const listed = me.companies.find((company) => company.id === companyId);
	return {
		id: companyId,
		displayName:
			listed !== undefined && listed.displayName !== ""
				? listed.displayName
				: freeeWords(locale).unnamedCompany(companyId),
	};
}

type Setup =
	| { ok: true; config: FreeeConfig; keys: FreeeKeys }
	| { ok: false; response: Response };

async function freeeSetup(c: AppContext): Promise<Setup> {
	const config = freeeConfig(c.env);
	if (config === null) {
		console.error(
			"FREEE_OAUTH_CLIENT_ID, FREEE_OAUTH_CLIENT_SECRET or FREEE_TOKEN_KEY is not set; refusing freee linking",
		);
		return {
			ok: false,
			response: page(
				c,
				500,
				freeeWords(UNKNOWN_LOCALE).pageNotConfigured,
				UNKNOWN_LOCALE,
			),
		};
	}
	try {
		return { ok: true, config, keys: await importFreeeKeys(config.tokenKey) };
	} catch (error) {
		console.error("FREEE_TOKEN_KEY cannot be used", error);
		return {
			ok: false,
			response: page(
				c,
				500,
				freeeWords(UNKNOWN_LOCALE).pageMisconfigured,
				UNKNOWN_LOCALE,
			),
		};
	}
}

async function checkState(
	c: AppContext,
	keys: FreeeKeys,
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
	const words = freeeWords(UNKNOWN_LOCALE);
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
	return new URL(FREEE_OAUTH_CALLBACK_PATH, c.req.url).href;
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
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(freeeWords(locale).pageTitle)}</title></head>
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
