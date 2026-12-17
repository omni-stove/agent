import { decryptRefreshToken, encryptRefreshToken } from "../google/keys";
import { MailboxError } from "../mail-replies/errors";
import type { ChatUser, Env } from "../types";
import {
	importMicrosoftKeys,
	type MicrosoftKeys,
	microsoftMailConfig,
} from "./mail-keys";
import {
	type ExchangedMicrosoftCode,
	MicrosoftTokenEndpoint,
	MicrosoftTokenError,
	type MicrosoftTokens,
} from "./mail-token-endpoint";
import type { OutlookAccountSource } from "./outlook-mailbox";

/** An access token is refreshed this long before it expires, so that it does not run out during a call. */
const ACCESS_MARGIN_MS = 5 * 60 * 1000;

/** A user's linked Microsoft account, as stored in `microsoft_links` (without the tokens). */
export interface MicrosoftMailLink extends ChatUser {
	/** The mailbox's address. */
	email: string;
	/** The Entra tenant the account belongs to. */
	tenantId: string;
	/** The scopes granted, space-separated as Entra ID sent them. */
	scopes: string;
	/** Unix epoch milliseconds when the user first linked. */
	createdAt: number;
	/** Unix epoch milliseconds when the user last linked, or the tokens were last refreshed. */
	updatedAt: number;
}

/**
 * Returns the {@link D1MicrosoftMailCredentials} over the Worker's D1 and Microsoft mail secrets.
 *
 * @param deps `fetch` for the token endpoint, defaulting to the global one; `now` defaults to `Date.now`.
 * @returns `null` when the Microsoft mail secrets are not all set (see `microsoftMailConfig`).
 * @throws If `MICROSOFT_TOKEN_KEY` is not 32 bytes in base64.
 */
export async function microsoftMailCredentialsFor(
	env: Env,
	deps: { fetch?: typeof fetch; now?: () => number } = {},
): Promise<D1MicrosoftMailCredentials | null> {
	const config = microsoftMailConfig(env);
	if (config === null) {
		return null;
	}
	return new D1MicrosoftMailCredentials({
		db: env.DB,
		keys: await importMicrosoftKeys(config.tokenKey),
		endpoint: new MicrosoftTokenEndpoint(config, { fetch: deps.fetch }),
		now: deps.now,
	});
}

/**
 * Returns where `OutlookMailbox` reads each person's Outlook account from: their link in `microsoft_links`, with an
 * access token refreshed as needed (`D1MicrosoftMailCredentials.accessToken`). A deployment without the Microsoft mail
 * secrets has no one linked.
 *
 * @param deps `fetch` for Entra ID's token endpoint, defaulting to the global one; `now` defaults to `Date.now`.
 * @returns A source that throws `MailboxError` `failed` when `MICROSOFT_TOKEN_KEY` is malformed, and what
 *   `accessToken` throws.
 */
export function outlookAccountSourceFor(
	env: Env,
	deps: { fetch?: typeof fetch; now?: () => number } = {},
): OutlookAccountSource {
	return async (user) => {
		let credentials: D1MicrosoftMailCredentials | null;
		try {
			credentials = await microsoftMailCredentialsFor(env, deps);
		} catch (error) {
			console.error("MICROSOFT_TOKEN_KEY cannot be used", error);
			throw new MailboxError("failed", "MICROSOFT_TOKEN_KEY cannot be used", {
				cause: error,
			});
		}
		if (credentials === null) {
			return null;
		}
		const link = await credentials.find(user);
		if (link === null) {
			return null;
		}
		return {
			address: link.email,
			accessToken: await credentials.accessToken(user),
		};
	};
}

interface MicrosoftLinkRow {
	email: string;
	tenant_id: string;
	refresh_token: string;
	access_token: string;
	access_expires_at: number;
	scopes: string;
	created_at: number;
	updated_at: number;
}

/**
 * The users' linked Microsoft accounts in D1's `microsoft_links`, with the tokens encrypted under
 * `MICROSOFT_TOKEN_KEY`, and the delegated access tokens Microsoft Graph is called with on their behalf.
 *
 * The access token is stored and reused until shortly before it expires: Entra ID gives a new refresh token with
 * every refresh, so two requests refreshing at once would each store their own and one would be lost.
 */
export class D1MicrosoftMailCredentials {
	readonly #db: D1Database;
	readonly #keys: MicrosoftKeys;
	readonly #endpoint: MicrosoftTokenEndpoint;
	readonly #now: () => number;

	/**
	 * @param deps `keys` from `importMicrosoftKeys(MICROSOFT_TOKEN_KEY)`; `endpoint` with the Entra app; `now` (Unix
	 *   epoch milliseconds) defaults to `Date.now`.
	 */
	constructor(deps: {
		db: D1Database;
		keys: MicrosoftKeys;
		endpoint: MicrosoftTokenEndpoint;
		now?: () => number;
	}) {
		this.#db = deps.db;
		this.#keys = deps.keys;
		this.#endpoint = deps.endpoint;
		this.#now = deps.now ?? Date.now;
	}

	/**
	 * Stores `user`'s Microsoft account and its tokens, replacing an earlier link but keeping when they first linked.
	 * `user` must be registered (`user_links`); the row is deleted with their registration.
	 *
	 * @throws If `user` is not registered (the foreign key of `microsoft_links`).
	 */
	async save(input: {
		user: ChatUser;
		email: string;
		tokens: ExchangedMicrosoftCode;
	}): Promise<void> {
		const now = this.#now();
		const [refreshToken, accessToken] = await Promise.all([
			encryptRefreshToken(this.#keys, input.user, input.tokens.refreshToken),
			encryptRefreshToken(this.#keys, input.user, input.tokens.accessToken),
		]);
		await this.#db
			.prepare(
				`INSERT INTO microsoft_links (platform, user_id, email, tenant_id, refresh_token, access_token, access_expires_at, scopes, created_at, updated_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
				ON CONFLICT (platform, user_id) DO UPDATE SET
					email = excluded.email,
					tenant_id = excluded.tenant_id,
					refresh_token = excluded.refresh_token,
					access_token = excluded.access_token,
					access_expires_at = excluded.access_expires_at,
					scopes = excluded.scopes,
					updated_at = excluded.updated_at`,
			)
			.bind(
				input.user.platform,
				input.user.userId,
				input.email,
				input.tokens.tenantId,
				refreshToken,
				accessToken,
				now + input.tokens.expiresIn * 1000,
				input.tokens.scopes,
				now,
			)
			.run();
	}

	/** Returns `user`'s linked account, or `null` if they have not linked one. */
	async find(user: ChatUser): Promise<MicrosoftMailLink | null> {
		const row = await this.#row(user);
		return row === null
			? null
			: {
					platform: user.platform,
					userId: user.userId,
					email: row.email,
					tenantId: row.tenant_id,
					scopes: row.scopes,
					createdAt: row.created_at,
					updatedAt: row.updated_at,
				};
	}

	/**
	 * Deletes `user`'s link. Entra ID has no endpoint that revokes a delegated refresh token for the app, so the user
	 * removes the app's access from their account page (or their administrator from the tenant) to revoke it there.
	 *
	 * @returns Whether there was a link.
	 */
	async unlink(user: ChatUser): Promise<boolean> {
		const result = await this.#db
			.prepare(
				"DELETE FROM microsoft_links WHERE platform = ?1 AND user_id = ?2",
			)
			.bind(user.platform, user.userId)
			.run();
		return (result.meta.changes ?? 0) > 0;
	}

	/**
	 * Returns the access token to call Microsoft Graph with as `user`: the stored one while it has more than five
	 * minutes left, a refreshed one otherwise. A refresh stores the new tokens only if no other request replaced the
	 * refresh token meanwhile; if one did, the access token that request stored is used.
	 *
	 * A refresh token Entra ID no longer accepts (`invalid_grant`: expired, revoked, the password changed; or the
	 * tenant withdrew its consent), or one that cannot be decrypted because `MICROSOFT_TOKEN_KEY` was replaced, deletes
	 * the link.
	 *
	 * @throws {MailboxError} `notLinked` when `user` has no link or it was deleted; `unauthorized` when Entra ID asks
	 *   the user to sign in again; `unreachable` when Entra ID could not be reached or failed; `failed` when it refused
	 *   the app or answered without a token.
	 */
	async accessToken(user: ChatUser): Promise<string> {
		const row = await this.#row(user);
		if (row === null) {
			throw new MailboxError("notLinked", "no Microsoft link");
		}
		const stored = await this.#storedToken(user, row);
		if (stored !== null) {
			return stored;
		}
		const refreshToken = await decryptRefreshToken(
			this.#keys,
			user,
			row.refresh_token,
		);
		if (refreshToken === null) {
			console.warn(
				`the Microsoft refresh token of ${user.platform}:${user.userId} cannot be decrypted; unlinking`,
			);
			await this.#unlinkToken(user, row.refresh_token);
			throw new MailboxError(
				"notLinked",
				"the Microsoft refresh token cannot be decrypted",
			);
		}
		let tokens: MicrosoftTokens;
		try {
			tokens = await this.#endpoint.refresh(refreshToken);
		} catch (error) {
			if (!(error instanceof MicrosoftTokenError)) {
				throw error;
			}
			return this.#refreshFailed(user, row, error);
		}
		const rotated = await this.#rotate(user, row.refresh_token, tokens);
		if (!rotated) {
			const replaced = await this.#replacedToken(user, row.refresh_token);
			if (replaced !== null) {
				return replaced;
			}
		}
		return tokens.accessToken;
	}

	async #refreshFailed(
		user: ChatUser,
		row: MicrosoftLinkRow,
		error: MicrosoftTokenError,
	): Promise<string> {
		switch (error.kind) {
			case "invalid_grant":
			case "admin_consent_required": {
				// Another request may have refreshed first and replaced the token; its tokens are then in the row.
				const replaced = await this.#replacedToken(user, row.refresh_token);
				if (replaced !== null) {
					return replaced;
				}
				await this.#unlinkToken(user, row.refresh_token);
				throw new MailboxError(
					"notLinked",
					"Entra ID no longer accepts the Microsoft refresh token",
					{ cause: error },
				);
			}
			case "interaction_required":
				throw new MailboxError(
					"unauthorized",
					"Entra ID asks the user to sign in again",
					{ cause: error },
				);
			case "unavailable":
				throw new MailboxError(
					"unreachable",
					"Entra ID could not be reached to refresh the Microsoft token",
					{ cause: error },
				);
			default:
				console.error(
					`refreshing the Microsoft token of ${user.platform}:${user.userId} failed`,
					error,
				);
				throw new MailboxError(
					"failed",
					"refreshing the Microsoft token failed",
					{ cause: error },
				);
		}
	}

	/** The row's access token while it has more than {@link ACCESS_MARGIN_MS} left; `null` otherwise. */
	async #storedToken(
		user: ChatUser,
		row: MicrosoftLinkRow,
	): Promise<string | null> {
		if (row.access_expires_at - ACCESS_MARGIN_MS <= this.#now()) {
			return null;
		}
		return decryptRefreshToken(this.#keys, user, row.access_token);
	}

	/** The access token another request stored after replacing `storedToken`; `null` if none did, or it is not usable. */
	async #replacedToken(
		user: ChatUser,
		storedToken: string,
	): Promise<string | null> {
		const current = await this.#row(user);
		if (current === null || current.refresh_token === storedToken) {
			return null;
		}
		return this.#storedToken(user, current);
	}

	async #row(user: ChatUser): Promise<MicrosoftLinkRow | null> {
		return this.#db
			.prepare(
				"SELECT email, tenant_id, refresh_token, access_token, access_expires_at, scopes, created_at, updated_at FROM microsoft_links WHERE platform = ?1 AND user_id = ?2",
			)
			.bind(user.platform, user.userId)
			.first<MicrosoftLinkRow>();
	}

	// Only the token that failed is deleted, so that a link the user made again in the meantime is kept.
	async #unlinkToken(user: ChatUser, storedToken: string): Promise<void> {
		await this.#db
			.prepare(
				"DELETE FROM microsoft_links WHERE platform = ?1 AND user_id = ?2 AND refresh_token = ?3",
			)
			.bind(user.platform, user.userId, storedToken)
			.run();
	}

	/** Stores refreshed `tokens` if the row still holds `storedToken`; returns whether it did. */
	async #rotate(
		user: ChatUser,
		storedToken: string,
		tokens: MicrosoftTokens,
	): Promise<boolean> {
		const now = this.#now();
		const [refreshToken, accessToken] = await Promise.all([
			tokens.refreshToken === null
				? storedToken
				: encryptRefreshToken(this.#keys, user, tokens.refreshToken),
			encryptRefreshToken(this.#keys, user, tokens.accessToken),
		]);
		const result = await this.#db
			.prepare(
				`UPDATE microsoft_links SET refresh_token = ?4, access_token = ?5, access_expires_at = ?6,
					scopes = CASE WHEN ?7 = '' THEN scopes ELSE ?7 END, updated_at = ?8
				WHERE platform = ?1 AND user_id = ?2 AND refresh_token = ?3`,
			)
			.bind(
				user.platform,
				user.userId,
				storedToken,
				refreshToken,
				accessToken,
				now + tokens.expiresIn * 1000,
				tokens.scopes,
				now,
			)
			.run();
		return (result.meta.changes ?? 0) > 0;
	}
}
