import {
	decryptRefreshToken,
	encryptRefreshToken,
	type GoogleKeys,
	importTokenKeys,
} from "../google/keys";
import { MailboxError } from "../mail-replies/errors";
import type { ChatUser, Env } from "../types";
import { parseAllowedHosts } from "./host";
import type { ImapAccounts as ImapAccountSource } from "./mailbox";

/** The IMAP settings of the Worker, from its secrets and variables. */
export interface ImapConfig {
	/** `IMAP_TOKEN_KEY`: 32 bytes in base64. */
	tokenKey: string;
	/** `IMAP_ALLOWED_HOSTS`, parsed; empty allows any public host. */
	allowedHosts: string[];
}

/**
 * Returns the IMAP settings of `env`, or `null` if `IMAP_TOKEN_KEY` is unset or blank, in which case no IMAP mailbox
 * can be registered.
 */
export function imapConfig(env: Env): ImapConfig | null {
	const tokenKey = env.IMAP_TOKEN_KEY?.trim() ?? "";
	if (tokenKey === "") {
		return null;
	}
	return { tokenKey, allowedHosts: parseAllowedHosts(env.IMAP_ALLOWED_HOSTS) };
}

/**
 * The keys derived from `IMAP_TOKEN_KEY`: `token` (AES-GCM) for the passwords in `imap_accounts`, `state` (HMAC) for
 * the link that opens the form. The same shape as Google's, so the encryption and state helpers of `../google/keys`
 * take them.
 */
export type ImapKeys = GoogleKeys;

/**
 * Derives {@link ImapKeys} from `IMAP_TOKEN_KEY` with HKDF-SHA256.
 *
 * @throws If `secret` is not base64 of exactly 32 bytes.
 */
export function importImapKeys(secret: string): Promise<ImapKeys> {
	return importTokenKeys(secret, {
		secretName: "IMAP_TOKEN_KEY",
		tokenInfo: "omni-stove-agent imap password",
		stateInfo: "omni-stove-agent imap form state",
	});
}

/** Where and as whom a mailbox is signed in to over IMAP with TLS. */
export interface ImapLogin {
	/** A public DNS name, checked by `checkImapHost`. */
	host: string;
	port: number;
	username: string;
	password: string;
}

/** A user's registered IMAP mailbox, as stored in `imap_accounts`, with the password decrypted. */
export interface ImapAccount extends ChatUser, ImapLogin {
	/** The folder drafts are saved in, or `null` to find it by its special-use flag (`\Drafts`). */
	draftsFolder: string | null;
	/** Unix epoch milliseconds when the user first registered it. */
	createdAt: number;
	/** Unix epoch milliseconds when the user last registered it. */
	updatedAt: number;
}

/**
 * What {@link D1ImapAccounts.read} found: the mailbox, none, or one whose password could not be decrypted (it was
 * stored under a replaced `IMAP_TOKEN_KEY`), which has been deleted so that the user registers it again.
 */
export type ImapAccountRead =
	| { status: "found"; account: ImapAccount }
	| { status: "none" }
	| { status: "lost" };

interface ImapAccountRow {
	host: string;
	port: number;
	username: string;
	password: string;
	drafts_folder: string | null;
	created_at: number;
	updated_at: number;
}

/**
 * The users' IMAP mailboxes in D1's `imap_accounts`, one per user, with the passwords encrypted under `IMAP_TOKEN_KEY`
 * and bound to the user, so that a leaked database alone does not open anyone's mail.
 *
 * Used by the IMAP form to store a mailbox it signed in to, and by the IMAP mailbox and the `mail` tool to read and
 * remove it.
 */
export class D1ImapAccounts {
	readonly #db: D1Database;
	readonly #keys: ImapKeys;
	readonly #now: () => number;

	/**
	 * @param deps `keys` from {@link importImapKeys}; `now` (Unix epoch milliseconds) defaults to `Date.now`.
	 */
	constructor(deps: { db: D1Database; keys: ImapKeys; now?: () => number }) {
		this.#db = deps.db;
		this.#keys = deps.keys;
		this.#now = deps.now ?? Date.now;
	}

	/** Tells whether `user` has registered a GitHub login, without which no mailbox of theirs can be stored. */
	async registered(user: ChatUser): Promise<boolean> {
		const row = await this.#db
			.prepare(
				"SELECT 1 AS found FROM user_links WHERE platform = ?1 AND user_id = ?2",
			)
			.bind(user.platform, user.userId)
			.first<{ found: number }>();
		return row !== null;
	}

	/**
	 * Stores `login` as `user`'s mailbox, replacing an earlier one but keeping when they first registered. The drafts
	 * folder found for the earlier one is kept only when the server and the user name stay the same.
	 *
	 * @returns `false`, storing nothing, when `user` has not registered a GitHub login.
	 */
	async save(user: ChatUser, login: ImapLogin): Promise<boolean> {
		const now = this.#now();
		const password = await encryptRefreshToken(
			this.#keys,
			user,
			login.password,
		);
		const result = await this.#db
			.prepare(
				`INSERT INTO imap_accounts (platform, user_id, host, port, username, password, drafts_folder, created_at,
					updated_at)
				SELECT ?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?7
				FROM user_links WHERE platform = ?1 AND user_id = ?2
				ON CONFLICT (platform, user_id) DO UPDATE SET
					drafts_folder = CASE
						WHEN imap_accounts.host = excluded.host AND imap_accounts.port = excluded.port
							AND imap_accounts.username = excluded.username
						THEN imap_accounts.drafts_folder
					END,
					host = excluded.host,
					port = excluded.port,
					username = excluded.username,
					password = excluded.password,
					updated_at = excluded.updated_at`,
			)
			.bind(
				user.platform,
				user.userId,
				login.host,
				login.port,
				login.username,
				password,
				now,
			)
			.run();
		return (result.meta.changes ?? 0) > 0;
	}

	/** Reads `user`'s mailbox with its password decrypted; see {@link ImapAccountRead}. */
	async read(user: ChatUser): Promise<ImapAccountRead> {
		const row = await this.#db
			.prepare(
				`SELECT host, port, username, password, drafts_folder, created_at, updated_at FROM imap_accounts
				WHERE platform = ?1 AND user_id = ?2`,
			)
			.bind(user.platform, user.userId)
			.first<ImapAccountRow>();
		if (row === null) {
			return { status: "none" };
		}
		const password = await decryptRefreshToken(this.#keys, user, row.password);
		if (password === null) {
			console.error(
				`the IMAP password of ${user.platform}:${user.userId} cannot be decrypted; deleting the mailbox`,
			);
			await this.#deleteStored(user, row.password);
			return { status: "lost" };
		}
		return {
			status: "found",
			account: {
				platform: user.platform,
				userId: user.userId,
				host: row.host,
				port: row.port,
				username: row.username,
				password,
				draftsFolder: row.drafts_folder,
				createdAt: row.created_at,
				updatedAt: row.updated_at,
			},
		};
	}

	/**
	 * Removes `user`'s mailbox, so that nothing of it is read again.
	 *
	 * @returns Whether there was one.
	 */
	async disconnect(user: ChatUser): Promise<boolean> {
		const result = await this.#db
			.prepare("DELETE FROM imap_accounts WHERE platform = ?1 AND user_id = ?2")
			.bind(user.platform, user.userId)
			.run();
		return (result.meta.changes ?? 0) > 0;
	}

	// Only the ciphertext that failed is deleted: the user may have registered the mailbox again meanwhile.
	async #deleteStored(user: ChatUser, stored: string): Promise<void> {
		await this.#db
			.prepare(
				"DELETE FROM imap_accounts WHERE platform = ?1 AND user_id = ?2 AND password = ?3",
			)
			.bind(user.platform, user.userId, stored)
			.run();
	}
}

/**
 * Returns where `ImapMailbox` reads each person's mailbox from: their row of `imap_accounts`, its password decrypted.
 * A deployment without `IMAP_TOKEN_KEY` has no one registered, and a mailbox whose password can no longer be decrypted
 * counts as none (`D1ImapAccounts.read` has deleted it, for the person to register it again).
 *
 * @returns A source that throws `MailboxError` `failed` when `IMAP_TOKEN_KEY` is malformed.
 */
export function imapAccountSourceFor(
	env: Env,
	now?: () => number,
): ImapAccountSource {
	return async (user) => {
		let accounts: D1ImapAccounts | null;
		try {
			accounts = await imapAccountsFor(env, now);
		} catch (error) {
			console.error("IMAP_TOKEN_KEY cannot be used", error);
			throw new MailboxError("failed", "IMAP_TOKEN_KEY cannot be used", {
				cause: error,
			});
		}
		if (accounts === null) {
			return null;
		}
		const read = await accounts.read(user);
		if (read.status !== "found") {
			return null;
		}
		const { host, port, username, password, draftsFolder } = read.account;
		return { host, port, username, password, draftsFolder };
	};
}

/**
 * Returns the {@link D1ImapAccounts} over the Worker's D1 and `IMAP_TOKEN_KEY`.
 *
 * @param now Unix epoch milliseconds; defaults to `Date.now`.
 * @returns `null` when `IMAP_TOKEN_KEY` is not set.
 * @throws If `IMAP_TOKEN_KEY` is not 32 bytes in base64.
 */
export async function imapAccountsFor(
	env: Env,
	now?: () => number,
): Promise<D1ImapAccounts | null> {
	const config = imapConfig(env);
	if (config === null) {
		return null;
	}
	return new D1ImapAccounts({
		db: env.DB,
		keys: await importImapKeys(config.tokenKey),
		now,
	});
}
