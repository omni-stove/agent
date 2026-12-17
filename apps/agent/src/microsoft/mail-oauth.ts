import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import {
	postedFromOwnPage,
	readConnectLink,
	useConnectLink,
} from "../google/connect-links";
import {
	encodeBase64Url,
	STATE_LIFETIME_MS,
	signState,
	verifyState,
} from "../google/keys";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { PLATFORM_NAMES } from "../settings/messages";
import type { ChatUser, Env } from "../types";
import { D1MicrosoftMailCredentials } from "./mail-credentials";
import {
	importMicrosoftKeys,
	type MicrosoftKeys,
	type MicrosoftMailConfig,
	microsoftMailConfig,
} from "./mail-keys";
import {
	MICROSOFT_OAUTH_CALLBACK_PATH,
	MICROSOFT_OAUTH_START_PATH,
} from "./mail-link";
import { microsoftMailWords } from "./mail-messages";
import {
	type ExchangedMicrosoftCode,
	MAIL_READ_WRITE_SCOPE,
	MICROSOFT_AUTHORIZE_URL,
	MICROSOFT_MAIL_SCOPES,
	MicrosoftTokenEndpoint,
	MicrosoftTokenError,
	needsAdminConsent,
} from "./mail-token-endpoint";

/** Microsoft Graph's profile of the signed-in user, read for the mailbox's address. */
export const GRAPH_ME_URL =
	"https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName";

// The PKCE verifier must not travel with the code through the redirect, or whoever intercepts the redirect could
// redeem the code; a cookie scoped to the callback keeps it in the browser that started.
const VERIFIER_COOKIE = "microsoft_oauth_verifier";

// The language of a page answered before a valid state, which carries the thread's language, has been read.
const UNKNOWN_LOCALE = DEFAULT_LOCALE;

/** What the OAuth routes reach besides the Worker's environment. */
export interface MicrosoftMailOAuthDeps {
	/** For the token endpoint and Graph's `/me`; defaults to the global `fetch`. Tests pass a fake Microsoft. */
	fetch?: typeof fetch;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

type AppContext = Context<{ Bindings: Env }>;

/**
 * The routes with which a registered user links their Microsoft account's Outlook mailbox, opened from the link of
 * `microsoftMailConnectUrl`:
 *
 * - `GET /oauth/microsoft/start?state=…` checks the signed `state`, that its link in `connect_links` has not been used
 *   and that the user is registered, and answers a page saying whose chat account (platform and name) the mailbox
 *   chosen next is linked to, with a button that posts the `state` back.
 * - `POST /oauth/microsoft/start` (the button, from the agent's own page only) uses the link up and redirects to Entra
 *   ID's consent screen of the `common` authority (work or school and personal accounts) for `MICROSOFT_MAIL_SCOPES`,
 *   letting the user pick the account, with PKCE (S256).
 * - `GET /oauth/microsoft/callback` exchanges the code, reads the tenant from the ID token and the address from
 *   Graph's `/me`, and stores them with the encrypted tokens for the user in `state`
 *   (`D1MicrosoftMailCredentials.save`), replacing an earlier link. It answers an HTML page naming the chat account
 *   and the address linked and telling the user to go back to the thread, in the thread's language that `state`
 *   carries.
 *
 * All answer HTML for a browser. A malformed, tampered or expired `state` (10 minutes), a link without an ID or
 * already used, an unregistered user, a consent the user declined, a tenant that needs its administrator's consent
 * (a page asking the user to get it), `Mail.ReadWrite` not granted, a code Entra ID no longer accepts, an account
 * without a mailbox, and a callback opened in another browser than the start are 400; a button posted from another
 * site is 403. Microsoft failing is 502, and unset Microsoft secrets 500. Mount it with
 * `app.route("/", microsoftMailOAuth())`; register `<origin>/oauth/microsoft/callback` as a Web redirect URI of the
 * Entra app, whose supported account types include personal Microsoft accounts.
 */
export function microsoftMailOAuth(deps: MicrosoftMailOAuthDeps = {}): Hono<{
	Bindings: Env;
}> {
	const app = new Hono<{ Bindings: Env }>();
	const now = deps.now ?? Date.now;
	const fetcher: typeof fetch =
		deps.fetch ?? ((input, init) => fetch(input, init));

	app.get(MICROSOFT_OAUTH_START_PATH, async (c) => {
		const setup = await microsoftSetup(c);
		if (!setup.ok) {
			return setup.response;
		}
		const value = c.req.query("state") ?? "";
		const checked = await checkState(c, setup.keys, value, now());
		if (!checked.ok) {
			return checked.response;
		}
		const { user, locale, link } = checked;
		const words = microsoftMailWords(locale);
		// Only read here: a link preview fetched by the chat platform must not use the link up.
		const found =
			link === undefined
				? null
				: await readConnectLink(c.env.DB, "microsoft", link, user, now());
		if (found === null) {
			return page(c, 400, words.linkInvalid, locale);
		}
		if (found.used) {
			return page(c, 400, words.linkUsed, locale);
		}
		if (!(await isRegistered(c.env.DB, user))) {
			return page(c, 400, words.notRegistered, locale);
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
				next: new URL(MICROSOFT_AUTHORIZE_URL).origin,
			},
		);
	});

	app.post(MICROSOFT_OAUTH_START_PATH, async (c) => {
		const setup = await microsoftSetup(c);
		if (!setup.ok) {
			return setup.response;
		}
		if (!postedFromOwnPage(c.req.raw)) {
			return page(
				c,
				403,
				microsoftMailWords(UNKNOWN_LOCALE).linkInvalid,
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
		const words = microsoftMailWords(locale);
		if (link === undefined) {
			return page(c, 400, words.linkInvalid, locale);
		}
		const used = await useConnectLink(
			c.env.DB,
			"microsoft",
			link,
			user,
			now(),
		);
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
			path: MICROSOFT_OAUTH_CALLBACK_PATH,
			httpOnly: true,
			secure: true,
			// Lax, not Strict: the callback is a navigation from login.microsoftonline.com.
			sameSite: "Lax",
			maxAge: STATE_LIFETIME_MS / 1000,
		});
		const authorize = new URL(MICROSOFT_AUTHORIZE_URL);
		authorize.search = new URLSearchParams({
			client_id: setup.config.clientId,
			redirect_uri: callbackUrl(c),
			response_type: "code",
			response_mode: "query",
			scope: MICROSOFT_MAIL_SCOPES.join(" "),
			// A browser signed in to another account (a personal one beside a work one) would otherwise link that one.
			prompt: "select_account",
			state,
			code_challenge: challenge,
			code_challenge_method: "S256",
		}).toString();
		c.header("Cache-Control", "no-store");
		c.header("Referrer-Policy", "no-referrer");
		return c.redirect(authorize.href, 303);
	});

	app.get(MICROSOFT_OAUTH_CALLBACK_PATH, async (c) => {
		const setup = await microsoftSetup(c);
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
		const words = microsoftMailWords(locale);
		const verifier = getCookie(c, VERIFIER_COOKIE);
		deleteCookie(c, VERIFIER_COOKIE, {
			path: MICROSOFT_OAUTH_CALLBACK_PATH,
			secure: true,
		});
		const denied = c.req.query("error");
		if (denied !== undefined) {
			if (
				needsAdminConsent(denied, c.req.query("error_description") ?? "")
			) {
				return page(
					c,
					400,
					words.adminConsent(setup.config.clientId),
					locale,
				);
			}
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
		// microsoft_links needs the registration, so the code is not redeemed for a link that could not be stored.
		if (!(await isRegistered(c.env.DB, user))) {
			return page(c, 400, words.notRegistered, locale);
		}
		const endpoint = new MicrosoftTokenEndpoint(setup.config, {
			fetch: fetcher,
		});
		let exchanged: ExchangedMicrosoftCode;
		try {
			exchanged = await endpoint.exchangeCode({
				code,
				codeVerifier: verifier,
				redirectUri: callbackUrl(c),
			});
		} catch (error) {
			if (!(error instanceof MicrosoftTokenError)) {
				throw error;
			}
			switch (error.kind) {
				case "invalid_grant":
					return page(c, 400, words.codeExpired, locale);
				case "admin_consent_required":
					return page(
						c,
						400,
						words.adminConsent(setup.config.clientId),
						locale,
					);
				case "interaction_required":
					return page(c, 400, words.signInAgain, locale);
				default:
					console.error(
						"exchanging a Microsoft authorization code failed",
						error,
					);
					return page(
						c,
						502,
						error.kind === "unavailable"
							? words.exchangeUnavailable
							: words.exchangeRefused,
						locale,
					);
			}
		}
		if (!grantsMailReadWrite(exchanged.scopes)) {
			return page(c, 400, words.scopesMissing, locale);
		}
		const address = await mailboxAddress(fetcher, exchanged.accessToken);
		if (!address.ok) {
			if (address.reason === "noMailbox") {
				return page(c, 400, words.noMailbox, locale);
			}
			return page(c, 502, words.meUnavailable, locale);
		}
		const credentials = new D1MicrosoftMailCredentials({
			db: c.env.DB,
			keys: setup.keys,
			endpoint,
			now,
		});
		await credentials.save({ user, email: address.email, tokens: exchanged });
		const found =
			link === undefined
				? null
				: await readConnectLink(c.env.DB, "microsoft", link, user, now());
		return page(
			c,
			200,
			words.linked(
				PLATFORM_NAMES[user.platform],
				found?.userName ?? user.userId,
				address.email,
			),
			locale,
		);
	});

	return app;
}

const GRAPH_RESOURCE = /^https:\/\/graph\.microsoft\.com\//i;

/**
 * Whether the granted scopes include `Mail.ReadWrite`. Entra ID names a Graph scope bare or by its full URI, in any
 * case.
 */
function grantsMailReadWrite(scopes: string): boolean {
	return scopes
		.split(" ")
		.map((scope) => scope.replace(GRAPH_RESOURCE, "").toLowerCase())
		.includes(MAIL_READ_WRITE_SCOPE.toLowerCase());
}

/**
 * Reads the address of the signed-in user's mailbox from Graph's `/me`: `mail`, or for an account without it (a
 * personal one) the `userPrincipalName` when it is an address. A guest's principal name (`…#EXT#@…`) is not one.
 */
async function mailboxAddress(
	fetcher: typeof fetch,
	accessToken: string,
): Promise<
	| { ok: true; email: string }
	| { ok: false; reason: "noMailbox" | "unavailable" }
> {
	let response: Response;
	try {
		response = await fetcher(GRAPH_ME_URL, {
			headers: {
				Authorization: `Bearer ${accessToken}`,
				Accept: "application/json",
			},
		});
	} catch (error) {
		console.error("reading the linked Microsoft user failed", error);
		return { ok: false, reason: "unavailable" };
	}
	let body: unknown;
	try {
		body = await response.json();
	} catch {
		body = null;
	}
	if (!response.ok || typeof body !== "object" || body === null) {
		console.error(
			`reading the linked Microsoft user failed: Graph answered ${response.status}`,
		);
		return { ok: false, reason: "unavailable" };
	}
	const { mail, userPrincipalName } = body as Record<string, unknown>;
	if (typeof mail === "string" && mail.trim() !== "") {
		return { ok: true, email: mail.trim() };
	}
	if (
		typeof userPrincipalName === "string" &&
		/^[^@\s#]+@[^@\s]+$/.test(userPrincipalName)
	) {
		return { ok: true, email: userPrincipalName };
	}
	return { ok: false, reason: "noMailbox" };
}

async function isRegistered(db: D1Database, user: ChatUser): Promise<boolean> {
	const row = await db
		.prepare(
			"SELECT 1 AS found FROM user_links WHERE platform = ?1 AND user_id = ?2",
		)
		.bind(user.platform, user.userId)
		.first<{ found: number }>();
	return row !== null;
}

type Setup =
	| { ok: true; config: MicrosoftMailConfig; keys: MicrosoftKeys }
	| { ok: false; response: Response };

async function microsoftSetup(c: AppContext): Promise<Setup> {
	const config = microsoftMailConfig(c.env);
	if (config === null) {
		console.error(
			"MICROSOFT_MAIL_CLIENT_ID, MICROSOFT_MAIL_CLIENT_SECRET or MICROSOFT_TOKEN_KEY is not set; refusing Outlook linking",
		);
		return {
			ok: false,
			response: page(
				c,
				500,
				microsoftMailWords(UNKNOWN_LOCALE).pageNotConfigured,
				UNKNOWN_LOCALE,
			),
		};
	}
	try {
		return {
			ok: true,
			config,
			keys: await importMicrosoftKeys(config.tokenKey),
		};
	} catch (error) {
		console.error("MICROSOFT_TOKEN_KEY cannot be used", error);
		return {
			ok: false,
			response: page(
				c,
				500,
				microsoftMailWords(UNKNOWN_LOCALE).pageMisconfigured,
				UNKNOWN_LOCALE,
			),
		};
	}
}

async function checkState(
	c: AppContext,
	keys: MicrosoftKeys,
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
	const words = microsoftMailWords(UNKNOWN_LOCALE);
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
	return new URL(MICROSOFT_OAUTH_CALLBACK_PATH, c.req.url).href;
}

/**
 * Answers `message` as an HTML page in `locale`: the language of the thread the link was sent to, when known.
 *
 * @param button Adds a button that posts `state` to {@link MICROSOFT_OAUTH_START_PATH}, which redirects to `next`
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
<form method="post" action="${MICROSOFT_OAUTH_START_PATH}"><input type="hidden" name="state" value="${escapeHtml(button.state)}"><button type="submit">${escapeHtml(button.button)}</button></form>`;
	return c.html(
		`<!doctype html>
<html lang="${locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(microsoftMailWords(locale).pageTitle)}</title></head>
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
