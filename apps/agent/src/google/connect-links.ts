import type { ChatUser } from "../types";
import { encodeBase64Url, STATE_LIFETIME_MS } from "./keys";

/**
 * The services a user links an account of with a link from the chat: an OAuth flow (Google, freee, Microsoft), or
 * the form with which an IMAP mailbox is registered (`imap`).
 */
export type ConnectService = "google" | "freee" | "microsoft" | "imap";

/** The chat user a link links an account to, with the name they go by in the thread when the platform gave one. */
export interface ConnectRequester extends ChatUser {
	name?: string;
}

/** A link of `connect_links` that has not expired. */
export interface ConnectLink {
	/** The name the user went by in the thread, or `null` when the platform gave none. */
	userName: string | null;
	used: boolean;
}

const ID_BYTES = 16;
const MAX_NAME_LENGTH = 100;

/**
 * Records a new link with which `user` links their `service` account, valid for {@link STATE_LIFETIME_MS} from
 * `now`, and deletes the links that have expired.
 *
 * Used by `googleConnectUrl`, `freeeConnectUrl`, `microsoftMailConnectUrl` and `imapConnectUrl`, which sign the
 * returned ID into the link's `state`.
 *
 * @returns The link's random ID.
 */
export async function issueConnectLink(
	db: D1Database,
	service: ConnectService,
	user: ConnectRequester,
	now: number,
): Promise<string> {
	const id = encodeBase64Url(crypto.getRandomValues(new Uint8Array(ID_BYTES)));
	const name = user.name?.trim().slice(0, MAX_NAME_LENGTH) ?? "";
	await db.batch([
		db.prepare("DELETE FROM connect_links WHERE expires_at <= ?1").bind(now),
		db
			.prepare(
				`INSERT INTO connect_links (id, service, platform, user_id, user_name, created_at, expires_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
			)
			.bind(
				id,
				service,
				user.platform,
				user.userId,
				name === "" ? null : name,
				now,
				now + STATE_LIFETIME_MS,
			),
	]);
	return id;
}

/**
 * Looks up the link `id` of `service` made for `user`, without using it.
 *
 * Used by the page before the consent screen, to name the user and to refuse a link already used, and by the
 * callback's page to name the user.
 *
 * @returns The link, or `null` when there is none for `user` or it has expired at `now`.
 */
export async function readConnectLink(
	db: D1Database,
	service: ConnectService,
	id: string,
	user: ChatUser,
	now: number,
): Promise<ConnectLink | null> {
	const row = await db
		.prepare(
			`SELECT user_name, used_at FROM connect_links
			WHERE id = ?1 AND service = ?2 AND platform = ?3 AND user_id = ?4 AND expires_at > ?5`,
		)
		.bind(id, service, user.platform, user.userId, now)
		.first<{ user_name: string | null; used_at: number | null }>();
	return row === null
		? null
		: { userName: row.user_name, used: row.used_at !== null };
}

/**
 * Marks the link `id` of `service` made for `user` used at `now`, and keeps it until {@link STATE_LIFETIME_MS} from
 * `now`, the end of the flow it starts, so that the callback's page can still name the user.
 *
 * Used when the button of the page before the consent screen is pressed. Of two presses of the same link, only one
 * gets the link.
 *
 * @returns The link, or `null` when there is none for `user`, it has expired at `now` or it was used already.
 */
export async function useConnectLink(
	db: D1Database,
	service: ConnectService,
	id: string,
	user: ChatUser,
	now: number,
): Promise<ConnectLink | null> {
	const row = await db
		.prepare(
			`UPDATE connect_links SET used_at = ?5, expires_at = ?6
			WHERE id = ?1 AND service = ?2 AND platform = ?3 AND user_id = ?4 AND used_at IS NULL AND expires_at > ?5
			RETURNING user_name`,
		)
		.bind(id, service, user.platform, user.userId, now, now + STATE_LIFETIME_MS)
		.first<{ user_name: string | null }>();
	return row === null ? null : { userName: row.user_name, used: true };
}

/**
 * Tells whether a form was posted from a page of the agent's own origin, so that another site cannot press the
 * button of the page before the consent screen for whoever holds a link.
 *
 * `Sec-Fetch-Site` is read where the browser sends it, else `Origin`; a request with neither is refused.
 */
export function postedFromOwnPage(request: Request): boolean {
	const site = request.headers.get("Sec-Fetch-Site");
	if (site !== null) {
		return site === "same-origin";
	}
	return request.headers.get("Origin") === new URL(request.url).origin;
}
