import {
	type ConnectRequester,
	issueConnectLink,
} from "../google/connect-links";
import { signState } from "../google/keys";
import type { Locale } from "../i18n/locale";
import type { Env } from "../types";
import { imapConfig, importImapKeys } from "./accounts";

/** Where a user's browser opens the form with which they register an IMAP mailbox. */
export const IMAP_CONNECT_PATH = "/imap/connect";

/**
 * Builds the link with which `user` registers an IMAP mailbox: {@link IMAP_CONNECT_PATH} on `origin` with a `state`
 * that names them and the link's ID in `connect_links`, signed with `IMAP_TOKEN_KEY`, valid for 10 minutes and usable
 * for one mailbox. The password is typed into the form it opens, never into the chat.
 *
 * Whoever opens the link registers their mailbox as `user`'s, so show it to `user` alone.
 *
 * @param origin The Worker's public origin (`https://agent.example.com`); a path on it is ignored.
 * @param user Who the link is for, with the name they go by in the thread, which the form shows.
 * @param locale The language of the thread the link is shown in, which the form is written in.
 * @param now Unix epoch milliseconds; defaults to `Date.now()`.
 * @returns The link, or `null` if `IMAP_TOKEN_KEY` is not set.
 * @throws If `IMAP_TOKEN_KEY` is not 32 bytes in base64.
 */
export async function imapConnectUrl(
	env: Env,
	origin: string,
	user: ConnectRequester,
	locale: Locale,
	now: number = Date.now(),
): Promise<string | null> {
	const config = imapConfig(env);
	if (config === null) {
		return null;
	}
	const keys = await importImapKeys(config.tokenKey);
	const link = await issueConnectLink(env.DB, "imap", user, now);
	const url = new URL(IMAP_CONNECT_PATH, origin);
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
