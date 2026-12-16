import type { Locale } from "../i18n/locale";
import type { Env } from "../types";
import { type ConnectRequester, issueConnectLink } from "./connect-links";
import { googleConfig, importGoogleKeys, signState } from "./keys";

/** Where a user's browser starts linking their Google account. */
export const GOOGLE_OAUTH_START_PATH = "/oauth/google/start";

/** Where Google's consent screen sends the browser back; register it as the OAuth client's redirect URI. */
export const GOOGLE_OAUTH_CALLBACK_PATH = "/oauth/google/callback";

/**
 * Builds the link with which `user` links their Google account: `GOOGLE_OAUTH_START_PATH` on `origin` with a
 * `state` that names them and the link's ID in `connect_links`, signed with `GOOGLE_TOKEN_KEY`, valid for 10 minutes
 * and usable once.
 *
 * Whoever opens the link and goes on from its page links their own Google account to `user`, so show it to `user`
 * alone.
 *
 * @param origin The Worker's public origin (`https://agent.example.com`); a path on it is ignored.
 * @param user Who the link is for, with the name they go by in the thread, which the link's pages show.
 * @param locale The language of the thread the link is shown in, which the link's pages are written in.
 * @param now Unix epoch milliseconds; defaults to `Date.now()`.
 * @returns The link, or `null` if the Google secrets are not all set.
 * @throws If `GOOGLE_TOKEN_KEY` is not 32 bytes in base64.
 * @feature connect_google
 */
export async function googleConnectUrl(
	env: Env,
	origin: string,
	user: ConnectRequester,
	locale: Locale,
	now: number = Date.now(),
): Promise<string | null> {
	const config = googleConfig(env);
	if (config === null) {
		return null;
	}
	const keys = await importGoogleKeys(config.tokenKey);
	const link = await issueConnectLink(env.DB, "google", user, now);
	const url = new URL(GOOGLE_OAUTH_START_PATH, origin);
	url.searchParams.set(
		"state",
		await signState(
			keys,
			{ platform: user.platform, userId: user.userId },
			now,
			locale,
			link,
		),
	);
	return url.href;
}
