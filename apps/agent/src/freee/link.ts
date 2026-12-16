import {
	type ConnectRequester,
	issueConnectLink,
} from "../google/connect-links";
import { signState } from "../google/keys";
import type { Locale } from "../i18n/locale";
import type { Env } from "../types";
import { freeeConfig, importFreeeKeys } from "./keys";

/** Where a user's browser starts linking their freee account. */
export const FREEE_OAUTH_START_PATH = "/oauth/freee/start";

/** Where freee's consent screen sends the browser back; register it as the freee app's callback URL. */
export const FREEE_OAUTH_CALLBACK_PATH = "/oauth/freee/callback";

/**
 * Builds the link with which `user` links their freee account: `FREEE_OAUTH_START_PATH` on `origin` with a
 * `state` that names them and the link's ID in `connect_links`, signed with `FREEE_TOKEN_KEY`, valid for 10 minutes
 * and usable once.
 *
 * Whoever opens the link and goes on from its page links their own freee account to `user`, so show it to `user`
 * alone.
 *
 * @param origin The Worker's public origin (`https://agent.example.com`); a path on it is ignored.
 * @param user Who the link is for, with the name they go by in the thread, which the link's pages show.
 * @param locale The language of the thread the link is shown in, which the link's pages are written in.
 * @param now Unix epoch milliseconds; defaults to `Date.now()`.
 * @returns The link, or `null` if the freee secrets are not all set.
 * @throws If `FREEE_TOKEN_KEY` is not 32 bytes in base64.
 * @feature connect_freee
 */
export async function freeeConnectUrl(
	env: Env,
	origin: string,
	user: ConnectRequester,
	locale: Locale,
	now: number = Date.now(),
): Promise<string | null> {
	const config = freeeConfig(env);
	if (config === null) {
		return null;
	}
	const keys = await importFreeeKeys(config.tokenKey);
	const link = await issueConnectLink(env.DB, "freee", user, now);
	const url = new URL(FREEE_OAUTH_START_PATH, origin);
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
