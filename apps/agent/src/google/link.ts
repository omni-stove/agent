import { DEFAULT_LOCALE, type Locale } from "../i18n/locale";
import type { ChatUser, Env } from "../types";
import { googleConfig, importGoogleKeys, signState } from "./keys";

/** Where a user's browser starts linking their Google account. */
export const GOOGLE_OAUTH_START_PATH = "/oauth/google/start";

/** Where Google's consent screen sends the browser back; register it as the OAuth client's redirect URI. */
export const GOOGLE_OAUTH_CALLBACK_PATH = "/oauth/google/callback";

/**
 * Builds the link with which `user` links their Google account: `GOOGLE_OAUTH_START_PATH` on `origin` with a
 * `state` that names them, signed with `GOOGLE_TOKEN_KEY` and valid for 10 minutes.
 *
 * Whoever opens the link links their own Google account to `user`, so show it to `user` alone.
 *
 * @param origin The Worker's public origin (`https://agent.example.com`); a path on it is ignored.
 * @param now Unix epoch milliseconds; defaults to `Date.now()`.
 * @param locale The language of the thread the link is shown in, which the pages after Google's consent screen
 *   are written in.
 * @returns The link, or `null` if the Google secrets are not all set.
 * @throws If `GOOGLE_TOKEN_KEY` is not 32 bytes in base64.
 */
export async function googleConnectUrl(
	env: Env,
	origin: string,
	user: ChatUser,
	now: number = Date.now(),
	locale: Locale = DEFAULT_LOCALE,
): Promise<string | null> {
	const config = googleConfig(env);
	if (config === null) {
		return null;
	}
	const keys = await importGoogleKeys(config.tokenKey);
	const url = new URL(GOOGLE_OAUTH_START_PATH, origin);
	url.searchParams.set("state", await signState(keys, user, now, locale));
	return url.href;
}
