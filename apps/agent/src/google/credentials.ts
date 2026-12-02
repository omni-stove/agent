import {
	DEFAULT_LOCALE,
	defaultLocale,
	type LocaleSource,
} from "../i18n/locale";
import {
	type GoogleAccessTokens,
	ReferenceReadError,
} from "../references/types";
import type { ChatUser, Env } from "../types";
import {
	decryptRefreshToken,
	encryptRefreshToken,
	type GoogleKeys,
	googleConfig,
	importGoogleKeys,
} from "./keys";
import { googleWords } from "./messages";
import {
	GoogleTokenEndpoint,
	GoogleTokenError,
	type RefreshedToken,
} from "./token-endpoint";

/** The reason, in Japanese, given when a user's link has to be made again; the link is deleted before it is given. */
export const GOOGLE_LINK_LOST_REASON = googleWords(DEFAULT_LOCALE).linkLost;

/** A user's linked Google account, as stored in `google_links` (without the refresh token). */
export interface GoogleLink extends ChatUser {
	googleEmail: string;
	/** The granted scopes, space-separated. */
	scopes: string;
	/** Unix epoch milliseconds when the user first linked. */
	createdAt: number;
	/** Unix epoch milliseconds when the user last linked, or Google last rotated the refresh token. */
	updatedAt: number;
}

/**
 * Returns the {@link D1GoogleCredentials} over the Worker's D1 and Google secrets.
 *
 * @param deps `fetch` for the token endpoint, defaulting to the global one; `now` defaults to `Date.now`;
 *   `locale` is the language of the reasons it throws, defaulting to `ja`.
 * @returns `null` when the Google secrets are not all set (see `googleConfig`).
 * @throws If `GOOGLE_TOKEN_KEY` is not 32 bytes in base64.
 */
export async function googleCredentialsFor(
	env: Env,
	deps: GoogleCredentialsDeps = {},
): Promise<D1GoogleCredentials | null> {
	const config = googleConfig(env);
	if (config === null) {
		return null;
	}
	return new D1GoogleCredentials({
		db: env.DB,
		keys: await importGoogleKeys(config.tokenKey),
		endpoint: new GoogleTokenEndpoint(config, { fetch: deps.fetch }),
		now: deps.now,
		locale: deps.locale,
	});
}

/** What {@link googleCredentialsFor} and {@link googleAccessTokensFor} take besides the env. */
export interface GoogleCredentialsDeps {
	fetch?: typeof fetch;
	now?: () => number;
	locale?: LocaleSource;
}

/** The reason, in Japanese, given for a Google link while the Worker's Google secrets are not all set. */
export const GOOGLE_NOT_CONFIGURED_REASON =
	googleWords(DEFAULT_LOCALE).readNotConfigured;

/**
 * Returns the {@link GoogleAccessTokens} the Google reader gets access tokens from: the
 * {@link D1GoogleCredentials} of {@link googleCredentialsFor}, built on the first call.
 *
 * Built lazily so that a Worker without the Google secrets, or with a malformed `GOOGLE_TOKEN_KEY`, still reads
 * every other source, and refuses only Google links with a reason.
 *
 * @param deps As for {@link googleCredentialsFor}; `locale` is also the language of the reasons given when the
 *   credentials cannot be built.
 */
export function googleAccessTokensFor(
	env: Env,
	deps: GoogleCredentialsDeps = {},
): GoogleAccessTokens {
	let credentials: Promise<D1GoogleCredentials | null> | undefined;
	const words = () => googleWords((deps.locale ?? defaultLocale)());
	return {
		async accessToken(user) {
			credentials ??= googleCredentialsFor(env, deps);
			let built: D1GoogleCredentials | null;
			try {
				built = await credentials;
			} catch (error) {
				console.error("GOOGLE_TOKEN_KEY cannot be used", error);
				throw new ReferenceReadError(words().tokenKeyBroken);
			}
			if (built === null) {
				throw new ReferenceReadError(words().readNotConfigured);
			}
			return built.accessToken(user);
		},
	};
}

interface GoogleLinkRow {
	platform: string;
	user_id: string;
	google_email: string;
	refresh_token: string;
	scopes: string;
	created_at: number;
	updated_at: number;
}

/**
 * The users' linked Google accounts in D1's `google_links`, with the refresh tokens encrypted under
 * `GOOGLE_TOKEN_KEY`, and the {@link GoogleAccessTokens} the Google reader gets access tokens from.
 *
 * Access tokens are refreshed on every call and not cached: a caller uses one within a single read, well inside
 * its hour of validity, and keeping none means nothing but the encrypted refresh token is ever at rest.
 */
export class D1GoogleCredentials implements GoogleAccessTokens {
	readonly #db: D1Database;
	readonly #keys: GoogleKeys;
	readonly #endpoint: GoogleTokenEndpoint;
	readonly #now: () => number;
	readonly #locale: LocaleSource;

	/**
	 * @param deps `keys` from `importGoogleKeys(GOOGLE_TOKEN_KEY)`; `endpoint` with the OAuth client; `now` (Unix
	 *   epoch milliseconds) defaults to `Date.now`; `locale` is the language of the reasons it throws, defaulting
	 *   to `ja`.
	 */
	constructor(deps: {
		db: D1Database;
		keys: GoogleKeys;
		endpoint: GoogleTokenEndpoint;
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
	 * Stores `user`'s Google account, replacing the account and refresh token of an earlier link but keeping when
	 * they first linked. The user need not have registered a GitHub login: the OAuth routes are reached only through
	 * a signed `state`, which is issued only to a user whose membership was checked.
	 */
	async save(input: {
		user: ChatUser;
		googleEmail: string;
		refreshToken: string;
		scopes: string;
	}): Promise<void> {
		const ciphertext = await encryptRefreshToken(
			this.#keys,
			input.user,
			input.refreshToken,
		);
		const now = this.#now();
		await this.#db
			.prepare(
				`INSERT INTO google_links (platform, user_id, google_email, refresh_token, scopes, created_at, updated_at)
				VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
				ON CONFLICT (platform, user_id) DO UPDATE SET
					google_email = excluded.google_email,
					refresh_token = excluded.refresh_token,
					scopes = excluded.scopes,
					updated_at = excluded.updated_at`,
			)
			.bind(
				input.user.platform,
				input.user.userId,
				input.googleEmail,
				ciphertext,
				input.scopes,
				now,
			)
			.run();
	}

	/** Returns `user`'s linked account, or `null` if they have not linked one. */
	async find(user: ChatUser): Promise<GoogleLink | null> {
		const row = await this.#row(user);
		return row === null
			? null
			: {
					platform: user.platform,
					userId: user.userId,
					googleEmail: row.google_email,
					scopes: row.scopes,
					createdAt: row.created_at,
					updatedAt: row.updated_at,
				};
	}

	/**
	 * Returns a fresh access token for `user`.
	 *
	 * A refresh token Google no longer accepts (`invalid_grant`: revoked, expired, or the account's password
	 * changed), or one that cannot be decrypted because `GOOGLE_TOKEN_KEY` was replaced, deletes the link.
	 *
	 * @returns `null` when `user` has not linked a Google account.
	 * @throws {ReferenceReadError} With {@link GOOGLE_LINK_LOST_REASON} (in the credentials' language) when the
	 *   link was deleted, or a reason to try again later or ask an administrator when Google failed or refused the
	 *   client.
	 */
	async accessToken(user: ChatUser): Promise<string | null> {
		const row = await this.#row(user);
		if (row === null) {
			return null;
		}
		const words = googleWords(this.#locale());
		const refreshToken = await decryptRefreshToken(
			this.#keys,
			user,
			row.refresh_token,
		);
		if (refreshToken === null) {
			console.warn(
				`the Google refresh token of ${user.platform}:${user.userId} cannot be decrypted; unlinking`,
			);
			await this.#unlink(user, row.refresh_token);
			throw new ReferenceReadError(words.linkLost);
		}
		let refreshed: RefreshedToken;
		try {
			refreshed = await this.#endpoint.refresh(refreshToken);
		} catch (error) {
			if (!(error instanceof GoogleTokenError)) {
				throw error;
			}
			if (error.kind === "invalid_grant") {
				await this.#unlink(user, row.refresh_token);
				throw new ReferenceReadError(words.linkLost);
			}
			console.error(
				`refreshing the Google token of ${user.platform}:${user.userId} failed`,
				error,
			);
			throw new ReferenceReadError(
				error.kind === "unavailable"
					? words.refreshUnavailable
					: words.refreshRefused,
			);
		}
		if (refreshed.refreshToken !== null) {
			await this.#rotate(user, row.refresh_token, refreshed.refreshToken);
		}
		return refreshed.accessToken;
	}

	async #row(user: ChatUser): Promise<GoogleLinkRow | null> {
		return this.#db
			.prepare(
				"SELECT platform, user_id, google_email, refresh_token, scopes, created_at, updated_at FROM google_links WHERE platform = ?1 AND user_id = ?2",
			)
			.bind(user.platform, user.userId)
			.first<GoogleLinkRow>();
	}

	// Only the token that failed is deleted, so that a link the user made again in the meantime is kept.
	async #unlink(user: ChatUser, storedToken: string): Promise<void> {
		await this.#db
			.prepare(
				"DELETE FROM google_links WHERE platform = ?1 AND user_id = ?2 AND refresh_token = ?3",
			)
			.bind(user.platform, user.userId, storedToken)
			.run();
	}

	async #rotate(
		user: ChatUser,
		storedToken: string,
		refreshToken: string,
	): Promise<void> {
		const ciphertext = await encryptRefreshToken(
			this.#keys,
			user,
			refreshToken,
		);
		await this.#db
			.prepare(
				"UPDATE google_links SET refresh_token = ?4, updated_at = ?5 WHERE platform = ?1 AND user_id = ?2 AND refresh_token = ?3",
			)
			.bind(user.platform, user.userId, storedToken, ciphertext, this.#now())
			.run();
	}
}
