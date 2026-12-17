import { type Context, Hono } from "hono";
import {
	postedFromOwnPage,
	readConnectLink,
	useConnectLink,
} from "../google/connect-links";
import { verifyState } from "../google/keys";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import { PLATFORM_NAMES } from "../settings/messages";
import type { ChatUser, Env } from "../types";
import {
	D1ImapAccounts,
	type ImapConfig,
	type ImapKeys,
	type ImapLogin,
	imapConfig,
	importImapKeys,
} from "./accounts";
import { type ImapConnect, ImapError, withImapSession } from "./client";
import { checkImapHost, type ImapHostRefusal } from "./host";
import { IMAP_CONNECT_PATH } from "./link";
import { appPasswordServiceOf, imapWords } from "./messages";

/** The port of IMAP over TLS, the one the form starts with. */
export const DEFAULT_IMAP_PORT = 993;

/**
 * Why a sign-in tried by an {@link ImapLoginCheck} failed:
 *
 * - `unreachable`: no TLS connection to the host and port (refused, timed out, a certificate that does not verify).
 * - `unauthorized`: the server refused the user name and password.
 * - `no_inbox`: signed in, but INBOX could not be opened.
 */
export type ImapLoginFailure = "unreachable" | "unauthorized" | "no_inbox";

/** What an {@link ImapLoginCheck} found. */
export type ImapLoginResult =
	| { ok: true }
	| { ok: false; reason: ImapLoginFailure };

/**
 * Signs in to `login` over IMAP with TLS, opens INBOX and signs out, telling whether the mailbox can be used. The
 * IMAP client provides it; it must not log or throw the password.
 */
export type ImapLoginCheck = (login: ImapLogin) => Promise<ImapLoginResult>;

// Shorter than LOGIN_TIMEOUT_MS, so that the session closes its own connection before the form gives up on it.
const CHECK_SESSION_TIMEOUT_MS = 25_000;

/**
 * Returns the {@link ImapLoginCheck} of the IMAP client: one session over `connect` (`workersImapConnect` in the
 * Worker) that signs in, opens INBOX read-only and logs out. A refused sign-in is `unauthorized`, an INBOX the server
 * refuses is `no_inbox`, and anything else that fails (no connection, no answer in time, a server that cannot be
 * read) is `unreachable`. The client's errors name no password.
 *
 * @param options `timeoutMs` bounds the session; defaults to {@link CHECK_SESSION_TIMEOUT_MS}.
 */
export function imapLoginCheck(
	connect: ImapConnect,
	options: { timeoutMs?: number } = {},
): ImapLoginCheck {
	return async (login) => {
		try {
			const inbox = await withImapSession(
				connect,
				login,
				async (session) => {
					try {
						await session.examine("INBOX");
						return true;
					} catch (error) {
						if (error instanceof ImapError && error.kind === "failed") {
							return false;
						}
						throw error;
					}
				},
				{ timeoutMs: options.timeoutMs ?? CHECK_SESSION_TIMEOUT_MS },
			);
			return inbox ? { ok: true } : { ok: false, reason: "no_inbox" };
		} catch (error) {
			if (!(error instanceof ImapError)) {
				throw error;
			}
			return {
				ok: false,
				reason: error.kind === "unauthorized" ? "unauthorized" : "unreachable",
			};
		}
	};
}

/** What the form's routes reach besides the Worker's environment. */
export interface ImapFormDeps {
	/** Tries the sign-in before a mailbox is stored. */
	checkLogin: ImapLoginCheck;
	/** For the DNS over HTTPS that checks the host; defaults to the global `fetch`. Tests pass a fake DNS. */
	fetch?: typeof fetch;
	/** Unix epoch milliseconds; defaults to `Date.now`. */
	now?: () => number;
}

// A sign-in that hangs is told as one that could not connect, rather than holding the page open.
const LOGIN_TIMEOUT_MS = 30_000;
const MAX_HOST_INPUT = 253;
const MAX_USERNAME_LENGTH = 320;
const MAX_PASSWORD_LENGTH = 1024;

// The language of a page answered before a valid state, which carries the thread's language, has been read.
const UNKNOWN_LOCALE = DEFAULT_LOCALE;

type AppContext = Context<{ Bindings: Env }>;
type Status = 200 | 400 | 403 | 500 | 502;

/** What the person typed, put back into the form when it is refused; never the password. */
interface FormValues {
	host: string;
	port: string;
	username: string;
}

/**
 * The routes with which a user registers an IMAP mailbox, opened from the link of `imapConnectUrl`:
 *
 * - `GET /imap/connect?state=…` checks the signed `state`, that its link in `connect_links` has not been used and that
 *   the user has registered a GitHub login, and answers a form of the server, port (993 to start with), user name and
 *   password, naming whose chat account (platform and name) the mailbox is linked to.
 * - `POST /imap/connect` (the form, from the agent's own page only) checks the host (`checkImapHost`), tries the
 *   sign-in and INBOX with `deps.checkLogin`, and only when both pass uses the link up and stores the mailbox with its
 *   password encrypted (`D1ImapAccounts.save`), replacing an earlier one. A refused form is answered again with the
 *   reason and what was typed, except the password, and the link stays usable until it expires.
 *
 * All answer HTML for a browser in the thread's language that `state` carries, and never carry the password. A
 * malformed, tampered or expired `state` (10 minutes), a link without an ID or already used, an unregistered user, and
 * a refused host, port, user name, password or sign-in are 400; a form posted from another site is 403; a host whose
 * name cannot be looked up or that cannot be connected to is 502; an unset or broken `IMAP_TOKEN_KEY` is 500. Mount it
 * with `app.route("/", imapForm(deps))`.
 */
export function imapForm(deps: ImapFormDeps): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();
	const now = deps.now ?? Date.now;

	app.get(IMAP_CONNECT_PATH, async (c) => {
		const setup = await imapSetup(c, now);
		if (!setup.ok) {
			return setup.response;
		}
		const value = c.req.query("state") ?? "";
		const opened = await openLink(c, setup, value, now());
		if (!opened.ok) {
			return opened.response;
		}
		return formPage(c, 200, opened.link, {
			host: "",
			port: String(DEFAULT_IMAP_PORT),
			username: "",
		});
	});

	app.post(IMAP_CONNECT_PATH, async (c) => {
		const setup = await imapSetup(c, now);
		if (!setup.ok) {
			return setup.response;
		}
		if (!postedFromOwnPage(c.req.raw)) {
			return messagePage(
				c,
				403,
				imapWords(UNKNOWN_LOCALE).otherSite,
				UNKNOWN_LOCALE,
			);
		}
		const form = await c.req.parseBody();
		const field = (name: string) => {
			const value = form[name];
			return typeof value === "string" ? value : "";
		};
		const opened = await openLink(c, setup, field("state"), now());
		if (!opened.ok) {
			return opened.response;
		}
		const { link } = opened;
		const words = imapWords(link.locale);
		const values: FormValues = {
			host: field("host").trim().slice(0, MAX_HOST_INPUT),
			port: field("port").trim(),
			username: field("username").trim(),
		};
		const password = field("password");
		const refuse = (status: Status, reason: string) =>
			formPage(c, status, link, values, reason);

		if (
			field("host").length > MAX_HOST_INPUT ||
			values.username.length > MAX_USERNAME_LENGTH ||
			password.length > MAX_PASSWORD_LENGTH
		) {
			return refuse(400, words.tooLong);
		}
		const port = parsePort(values.port);
		if (port === null) {
			return refuse(400, words.portInvalid);
		}
		if (values.username === "") {
			return refuse(400, words.usernameMissing);
		}
		if (password === "") {
			return refuse(400, words.passwordMissing);
		}
		const host = await checkImapHost(values.host, {
			allowedHosts: setup.config.allowedHosts,
			fetch: deps.fetch,
		});
		if (!host.ok) {
			return refuse(
				host.reason === "lookup_failed" ? 502 : 400,
				hostRefusal(host.reason, values.host, link.locale),
			);
		}
		const login: ImapLogin = {
			host: host.host,
			port,
			username: values.username,
			password,
		};
		const result = await tryLogin(deps.checkLogin, login);
		if (!result.ok) {
			console.warn(
				`signing in to the IMAP server ${login.host}:${login.port} failed: ${result.reason}`,
			);
			if (result.reason === "unreachable") {
				return refuse(502, words.unreachable(login.host, login.port));
			}
			if (result.reason === "no_inbox") {
				return refuse(400, words.noInbox);
			}
			const service = appPasswordServiceOf(login.host);
			return refuse(
				400,
				service === null
					? words.unauthorized
					: words.unauthorizedNeedsAppPassword(words.appPassword[service]),
			);
		}
		const used = await useConnectLink(
			c.env.DB,
			"imap",
			link.id,
			link.user,
			now(),
		);
		if (used === null) {
			return messagePage(c, 400, words.linkUsed, link.locale);
		}
		if (!(await setup.accounts.save(link.user, login))) {
			return messagePage(c, 400, words.notRegistered, link.locale);
		}
		return messagePage(
			c,
			200,
			words.linked(
				PLATFORM_NAMES[link.user.platform],
				used.userName ?? link.user.userId,
				login.host,
				login.username,
			),
			link.locale,
		);
	});

	return app;
}

type Setup =
	| {
			ok: true;
			config: ImapConfig;
			keys: ImapKeys;
			accounts: D1ImapAccounts;
	  }
	| { ok: false; response: Response };

async function imapSetup(c: AppContext, now: () => number): Promise<Setup> {
	const config = imapConfig(c.env);
	const words = imapWords(UNKNOWN_LOCALE);
	if (config === null) {
		console.error("IMAP_TOKEN_KEY is not set; refusing IMAP mailboxes");
		return {
			ok: false,
			response: messagePage(c, 500, words.pageNotConfigured, UNKNOWN_LOCALE),
		};
	}
	let keys: ImapKeys;
	try {
		keys = await importImapKeys(config.tokenKey);
	} catch (error) {
		console.error("IMAP_TOKEN_KEY cannot be used", error);
		return {
			ok: false,
			response: messagePage(c, 500, words.pageMisconfigured, UNKNOWN_LOCALE),
		};
	}
	return {
		ok: true,
		config,
		keys,
		accounts: new D1ImapAccounts({ db: c.env.DB, keys, now }),
	};
}

/** The link a form was opened or posted with, checked to be usable. */
interface OpenLink {
	id: string;
	/** The signed `state`, carried in the form. */
	state: string;
	user: ChatUser;
	locale: Locale;
	/** The name the user went by in the thread, or their ID when the platform gave none. */
	name: string;
}

/**
 * Checks the signed `state`, that its link exists and has not been used, and that its user has registered, without
 * using the link up: a link preview fetched by the chat platform, and a form refused for a typo, must leave it usable.
 */
async function openLink(
	c: AppContext,
	setup: Extract<Setup, { ok: true }>,
	value: string,
	now: number,
): Promise<{ ok: true; link: OpenLink } | { ok: false; response: Response }> {
	const verified = await verifyState(setup.keys, value, now);
	if (!verified.ok) {
		const words = imapWords(UNKNOWN_LOCALE);
		return {
			ok: false,
			response: messagePage(
				c,
				400,
				verified.reason === "expired" ? words.linkExpired : words.linkInvalid,
				UNKNOWN_LOCALE,
			),
		};
	}
	const { platform, userId, locale, link: id } = verified.state;
	const user: ChatUser = { platform, userId };
	const words = imapWords(locale);
	const found =
		id === undefined
			? null
			: await readConnectLink(c.env.DB, "imap", id, user, now);
	if (id === undefined || found === null) {
		return {
			ok: false,
			response: messagePage(c, 400, words.linkInvalid, locale),
		};
	}
	if (found.used) {
		return {
			ok: false,
			response: messagePage(c, 400, words.linkUsed, locale),
		};
	}
	if (!(await setup.accounts.registered(user))) {
		return {
			ok: false,
			response: messagePage(c, 400, words.notRegistered, locale),
		};
	}
	return {
		ok: true,
		link: {
			id,
			state: value,
			user,
			locale,
			name: found.userName ?? userId,
		},
	};
}

function parsePort(text: string): number | null {
	if (text === "") {
		return DEFAULT_IMAP_PORT;
	}
	if (!/^[0-9]{1,5}$/.test(text)) {
		return null;
	}
	const port = Number(text);
	return port >= 1 && port <= 65535 ? port : null;
}

function hostRefusal(
	reason: ImapHostRefusal,
	host: string,
	locale: Locale,
): string {
	const words = imapWords(locale);
	switch (reason) {
		case "invalid":
			return words.hostInvalid;
		case "literal":
			return words.hostLiteral;
		case "local":
			return words.hostLocal;
		case "not_allowed":
			return words.hostNotAllowed(host);
		case "not_found":
			return words.hostNotFound(host);
		case "private":
			return words.hostPrivate(host);
		case "lookup_failed":
			return words.hostLookupFailed;
	}
}

/**
 * Runs `check`, telling a sign-in that throws or takes over {@link LOGIN_TIMEOUT_MS} as `unreachable`. What is logged
 * of a thrown error has the password cut out, as a client may echo what it sent.
 */
async function tryLogin(
	check: ImapLoginCheck,
	login: ImapLogin,
): Promise<ImapLoginResult> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<ImapLoginResult>((resolve) => {
		timer = setTimeout(
			() => resolve({ ok: false, reason: "unreachable" }),
			LOGIN_TIMEOUT_MS,
		);
	});
	try {
		return await Promise.race([check(login), timeout]);
	} catch (error) {
		const text =
			error instanceof Error
				? `${error.name}: ${error.message}`
				: "a non-error";
		console.error(
			`checking the IMAP sign-in to ${login.host}:${login.port} threw`,
			text.replaceAll(login.password, "[password]"),
		);
		return { ok: false, reason: "unreachable" };
	} finally {
		clearTimeout(timer);
	}
}

/** Answers the form, with `error` above it when a post was refused; the password field always starts empty. */
function formPage(
	c: AppContext,
	status: Status,
	link: OpenLink,
	values: FormValues,
	error?: string,
): Response {
	const words = imapWords(link.locale);
	const input = (
		name: string,
		label: string,
		attributes: string,
		value?: string,
	) =>
		`<p><label>${escapeHtml(label)}<br><input name="${name}" ${attributes}${value === undefined ? "" : ` value="${escapeHtml(value)}"`}></label></p>`;
	const body = `<p>${escapeHtml(words.intro(PLATFORM_NAMES[link.user.platform], link.name))}</p>
${error === undefined ? "" : `<p role="alert"><strong>${escapeHtml(error)}</strong></p>\n`}<p>${escapeHtml(words.appPasswordNote)}</p>
<form method="post" action="${IMAP_CONNECT_PATH}">
<input type="hidden" name="state" value="${escapeHtml(link.state)}">
${input("host", words.hostLabel, `required maxlength="${MAX_HOST_INPUT}" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="imap.example.com"`, values.host)}
${input("port", words.portLabel, `required inputmode="numeric" pattern="[0-9]{1,5}"`, values.port)}
${input("username", words.usernameLabel, `required maxlength="${MAX_USERNAME_LENGTH}" autocomplete="username" autocapitalize="off" spellcheck="false"`, values.username)}
${input("password", words.passwordLabel, `type="password" required maxlength="${MAX_PASSWORD_LENGTH}" autocomplete="current-password"`)}
<p><button type="submit">${escapeHtml(words.submit)}</button></p>
</form>`;
	return html(c, status, link.locale, body, true);
}

function messagePage(
	c: AppContext,
	status: Status,
	message: string,
	locale: Locale,
): Response {
	return html(c, status, locale, `<p>${escapeHtml(message)}</p>`, false);
}

function html(
	c: AppContext,
	status: Status,
	locale: Locale,
	body: string,
	withForm: boolean,
): Response {
	c.header("Cache-Control", "no-store");
	// The URL carries the state, which must not leak to another site. The page with the form sends its own origin, by
	// which the post is told apart from one by another site.
	c.header("Referrer-Policy", withForm ? "same-origin" : "no-referrer");
	c.header(
		"Content-Security-Policy",
		withForm
			? "default-src 'none'; form-action 'self'; frame-ancestors 'none'"
			: "default-src 'none'; frame-ancestors 'none'",
	);
	return c.html(
		`<!doctype html>
<html lang="${locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(imapWords(locale).pageTitle)}</title></head>
<body>
${body}
</body>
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
