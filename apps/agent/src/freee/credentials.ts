import { decryptRefreshToken, encryptRefreshToken } from "../google/keys";
import {
	DEFAULT_LOCALE,
	defaultLocale,
	type LocaleSource,
} from "../i18n/locale";
import type { ChatUser, Env } from "../types";
import { type FreeeKeys, freeeConfig, importFreeeKeys } from "./keys";
import { freeeWords } from "./messages";
import {
	FreeeTokenEndpoint,
	FreeeTokenError,
	type FreeeTokens,
} from "./token-endpoint";

/** The reason, in Japanese, given when a user's link has to be made again; the link is deleted before it is given. */
export const FREEE_LINK_LOST_REASON = freeeWords(DEFAULT_LOCALE).linkLost;

/** The reason, in Japanese, given for a freee link while the Worker's freee secrets are not all set. */
export const FREEE_NOT_CONFIGURED_REASON =
	freeeWords(DEFAULT_LOCALE).notConfigured;

/** An access token is refreshed this long before it expires, so that it does not run out during a call. */
const ACCESS_MARGIN_MS = 5 * 60 * 1000;

/**
 * Raised when a linked user's freee session cannot be had; the message is the reason to tell them, in the
 * credentials' language: the link was lost ({@link FREEE_LINK_LOST_REASON}), freee could not be reached, or the
 * app was refused.
 */
export class FreeeSessionError extends Error {
	override readonly name = "FreeeSessionError";
}

/** A user's linked freee account, as stored in `freee_links` (without the tokens). */
export interface FreeeLink extends ChatUser {
	freeeUserId: number;
	freeeEmail: string;
	/** The company (事業所) the link is bound to. */
	companyId: number;
	companyName: string;
	/** Unix epoch milliseconds when the stored refresh token was issued; freee expires it 90 days later. */
	refreshIssuedAt: number;
	/** Unix epoch milliseconds when the user first linked. */
	createdAt: number;
	/** Unix epoch milliseconds when the user last linked, or the tokens were last refreshed. */
	updatedAt: number;
}

/** What a call to freee's API on a user's behalf needs. */
export interface FreeeSession {
	accessToken: string;
	companyId: number;
	companyName: string;
}

/**
 * Returns the {@link D1FreeeCredentials} over the Worker's D1 and freee secrets.
 *
 * @param deps `fetch` for the token endpoint, defaulting to the global one; `now` defaults to `Date.now`;
 *   `locale` is the language of the reasons it throws, defaulting to `ja`.
 * @returns `null` when the freee secrets are not all set (see `freeeConfig`).
 * @throws If `FREEE_TOKEN_KEY` is not 32 bytes in base64.
 */
export async function freeeCredentialsFor(
	env: Env,
	deps: {
		fetch?: typeof fetch;
		now?: () => number;
		locale?: LocaleSource;
	} = {},
): Promise<D1FreeeCredentials | null> {
	const config = freeeConfig(env);
	if (config === null) {
		return null;
	}
	return new D1FreeeCredentials({
		db: env.DB,
		keys: await importFreeeKeys(config.tokenKey),
		endpoint: new FreeeTokenEndpoint(config, { fetch: deps.fetch }),
		now: deps.now,
		locale: deps.locale,
	});
}

interface FreeeLinkRow {
	freee_user_id: number;
	freee_email: string;
	company_id: number;
	company_name: string;
	refresh_token: string;
	access_token: string;
	access_expires_at: number;
	refresh_issued_at: number;
	created_at: number;
	updated_at: number;
}

/**
 * The users' linked freee accounts in D1's `freee_links`, with the tokens encrypted under `FREEE_TOKEN_KEY`, and
 * the sessions freee's API is called with on their behalf.
 *
 * Unlike Google's links, the access token is stored and reused until shortly before it expires: a freee refresh
 * token is single-use, so every refresh rotates it, and two requests refreshing with the same one would leave
 * one of them refused.
 */
export class D1FreeeCredentials {
	readonly #db: D1Database;
	readonly #keys: FreeeKeys;
	readonly #endpoint: FreeeTokenEndpoint;
	readonly #now: () => number;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `keys` from `importFreeeKeys(FREEE_TOKEN_KEY)`; `endpoint` with the freee app; `now` (Unix epoch
	 *   milliseconds) defaults to `Date.now`; `locale` is the language of the reasons it throws, defaulting to `ja`.
	 */
	constructor(deps: {
		db: D1Database;
		keys: FreeeKeys;
		endpoint: FreeeTokenEndpoint;
		now?: () => number;
		locale?: LocaleSource;
	}) {
		this.#db = deps.db;
		this.#keys = deps.keys;
		this.#endpoint = deps.endpoint;
		this.#now = deps.now ?? Date.now;
		this.#locale = deps.locale ?? defaultLocale;
	}

	/**
	 * Stores `user`'s freee account, company and tokens, replacing an earlier link but keeping when they first
	 * linked. The user need not have registered a GitHub login: the OAuth routes are reached only through a signed
	 * `state`, which is issued only to a user whose membership was checked.
	 */
	async save(input: {
		user: ChatUser;
		freeeUserId: number;
		freeeEmail: string;
		companyId: number;
		companyName: string;
		tokens: FreeeTokens;
	}): Promise<void> {
		const now = this.#now();
		const [refreshToken, accessToken] = await Promise.all([
			encryptRefreshToken(this.#keys, input.user, input.tokens.refreshToken),
			encryptRefreshToken(this.#keys, input.user, input.tokens.accessToken),
		]);
		await this.#db
			.prepare(
				`INSERT INTO freee_links (platform, user_id, freee_user_id, freee_email, company_id, company_name, refresh_token, access_token, access_expires_at, refresh_issued_at, created_at, updated_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?10)
				ON CONFLICT (platform, user_id) DO UPDATE SET
					freee_user_id = excluded.freee_user_id,
					freee_email = excluded.freee_email,
					company_id = excluded.company_id,
					company_name = excluded.company_name,
					refresh_token = excluded.refresh_token,
					access_token = excluded.access_token,
					access_expires_at = excluded.access_expires_at,
					refresh_issued_at = excluded.refresh_issued_at,
					updated_at = excluded.updated_at`,
			)
			.bind(
				input.user.platform,
				input.user.userId,
				input.freeeUserId,
				input.freeeEmail,
				input.companyId,
				input.companyName,
				refreshToken,
				accessToken,
				now + input.tokens.expiresIn * 1000,
				now,
			)
			.run();
	}

	/** Returns `user`'s linked account, or `null` if they have not linked one. */
	async find(user: ChatUser): Promise<FreeeLink | null> {
		const row = await this.#row(user);
		return row === null
			? null
			: {
					platform: user.platform,
					userId: user.userId,
					freeeUserId: row.freee_user_id,
					freeeEmail: row.freee_email,
					companyId: row.company_id,
					companyName: row.company_name,
					refreshIssuedAt: row.refresh_issued_at,
					createdAt: row.created_at,
					updatedAt: row.updated_at,
				};
	}

	/**
	 * Returns the session to call freee's API with as `user`: the stored access token while it has more than five
	 * minutes left, a refreshed one otherwise. A refresh stores the new tokens only if no other request replaced
	 * the refresh token meanwhile; if one did, the access token that request stored is used.
	 *
	 * A refresh token freee no longer accepts (`invalid_grant`: used, past its 90 days, or revoked), or one that
	 * cannot be decrypted because `FREEE_TOKEN_KEY` was replaced, deletes the link.
	 *
	 * @returns `null` when `user` has not linked a freee account.
	 * @throws {FreeeSessionError} With {@link FREEE_LINK_LOST_REASON} (in the credentials' language) when the link
	 *   was deleted, or a reason to try again later or ask an administrator when freee failed or refused the app.
	 */
	async session(user: ChatUser): Promise<FreeeSession | null> {
		const row = await this.#row(user);
		if (row === null) {
			return null;
		}
		const stored = await this.#storedSession(user, row);
		if (stored !== null) {
			return stored;
		}
		const words = freeeWords(this.#locale());
		const refreshToken = await decryptRefreshToken(
			this.#keys,
			user,
			row.refresh_token,
		);
		if (refreshToken === null) {
			console.warn(
				`the freee refresh token of ${user.platform}:${user.userId} cannot be decrypted; unlinking`,
			);
			await this.#unlink(user, row.refresh_token);
			throw new FreeeSessionError(words.linkLost);
		}
		let tokens: FreeeTokens;
		try {
			tokens = await this.#endpoint.refresh(refreshToken);
		} catch (error) {
			if (!(error instanceof FreeeTokenError)) {
				throw error;
			}
			if (error.kind === "invalid_grant") {
				// Another request may have used the same single-use token first; its tokens are then in the row.
				const replaced = await this.#replacedSession(user, row.refresh_token);
				if (replaced !== null) {
					return replaced;
				}
				await this.#unlink(user, row.refresh_token);
				throw new FreeeSessionError(words.linkLost);
			}
			console.error(
				`refreshing the freee token of ${user.platform}:${user.userId} failed`,
				error,
			);
			throw new FreeeSessionError(
				error.kind === "unavailable"
					? words.refreshUnavailable
					: words.refreshRefused,
			);
		}
		const rotated = await this.#rotate(user, row.refresh_token, tokens);
		if (!rotated) {
			const replaced = await this.#replacedSession(user, row.refresh_token);
			if (replaced !== null) {
				return replaced;
			}
		}
		return {
			accessToken: tokens.accessToken,
			companyId: row.company_id,
			companyName: row.company_name,
		};
	}

	/** The row's access token while it has more than {@link ACCESS_MARGIN_MS} left; `null` otherwise. */
	async #storedSession(
		user: ChatUser,
		row: FreeeLinkRow,
	): Promise<FreeeSession | null> {
		if (row.access_expires_at - ACCESS_MARGIN_MS <= this.#now()) {
			return null;
		}
		const accessToken = await decryptRefreshToken(
			this.#keys,
			user,
			row.access_token,
		);
		return accessToken === null
			? null
			: {
					accessToken,
					companyId: row.company_id,
					companyName: row.company_name,
				};
	}

	/** The session another request stored after replacing `storedToken`; `null` if none did, or it is not usable. */
	async #replacedSession(
		user: ChatUser,
		storedToken: string,
	): Promise<FreeeSession | null> {
		const current = await this.#row(user);
		if (current === null || current.refresh_token === storedToken) {
			return null;
		}
		return this.#storedSession(user, current);
	}

	async #row(user: ChatUser): Promise<FreeeLinkRow | null> {
		return this.#db
			.prepare(
				"SELECT freee_user_id, freee_email, company_id, company_name, refresh_token, access_token, access_expires_at, refresh_issued_at, created_at, updated_at FROM freee_links WHERE platform = ?1 AND user_id = ?2",
			)
			.bind(user.platform, user.userId)
			.first<FreeeLinkRow>();
	}

	// Only the token that failed is deleted, so that a link the user made again in the meantime is kept.
	async #unlink(user: ChatUser, storedToken: string): Promise<void> {
		await this.#db
			.prepare(
				"DELETE FROM freee_links WHERE platform = ?1 AND user_id = ?2 AND refresh_token = ?3",
			)
			.bind(user.platform, user.userId, storedToken)
			.run();
	}

	/** Stores refreshed `tokens` if the row still holds `storedToken`; returns whether it did. */
	async #rotate(
		user: ChatUser,
		storedToken: string,
		tokens: FreeeTokens,
	): Promise<boolean> {
		const now = this.#now();
		const [refreshToken, accessToken] = await Promise.all([
			encryptRefreshToken(this.#keys, user, tokens.refreshToken),
			encryptRefreshToken(this.#keys, user, tokens.accessToken),
		]);
		const result = await this.#db
			.prepare(
				`UPDATE freee_links SET refresh_token = ?4, access_token = ?5, access_expires_at = ?6, refresh_issued_at = ?7, updated_at = ?7
				WHERE platform = ?1 AND user_id = ?2 AND refresh_token = ?3`,
			)
			.bind(
				user.platform,
				user.userId,
				storedToken,
				refreshToken,
				accessToken,
				now + tokens.expiresIn * 1000,
				now,
			)
			.run();
		return (result.meta.changes ?? 0) > 0;
	}
}
