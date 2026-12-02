import { signState } from "../google/keys";
import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { ChatUser, Env } from "../types";
import { freeeConfig, importFreeeKeys } from "./keys";

/** Where a user's browser starts linking their freee account. */
export const FREEE_OAUTH_START_PATH = "/oauth/freee/start";

/** Where freee's consent screen sends the browser back; register it as the freee app's callback URL. */
export const FREEE_OAUTH_CALLBACK_PATH = "/oauth/freee/callback";

/**
 * Builds the link with which `user` links their freee account: `FREEE_OAUTH_START_PATH` on `origin` with a
 * `state` that names them, signed with `FREEE_TOKEN_KEY` and valid for 10 minutes.
 *
 * Whoever opens the link links their own freee account to `user`, so show it to `user` alone.
 *
 * @param origin The Worker's public origin (`https://agent.example.com`); a path on it is ignored.
 * @param now Unix epoch milliseconds; defaults to `Date.now()`.
 * @param locale The language of the thread the link is shown in, which the pages after freee's consent screen
 *   are written in.
 * @returns The link, or `null` if the freee secrets are not all set.
 * @throws If `FREEE_TOKEN_KEY` is not 32 bytes in base64.
 */
export async function freeeConnectUrl(
	env: Env,
	origin: string,
	user: ChatUser,
	now: number = Date.now(),
	locale: Locale = DEFAULT_LOCALE,
): Promise<string | null> {
	const config = freeeConfig(env);
	if (config === null) {
		return null;
	}
	const keys = await importFreeeKeys(config.tokenKey);
	const url = new URL(FREEE_OAUTH_START_PATH, origin);
	url.searchParams.set("state", await signState(keys, user, now, locale));
	return url.href;
}
