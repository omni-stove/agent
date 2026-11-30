import { decodeBase64Url, type GoogleConfig } from "./keys";

/** Google's OAuth 2.0 token endpoint, where codes are exchanged and refresh tokens used. */
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

/** What exchanging an authorization code returned. */
export interface ExchangedCode {
	refreshToken: string;
	/** The scopes the user granted, space-separated. The user may have unchecked some of those asked for. */
	scopes: string;
	/** The linked account's address, from the ID token. */
	email: string;
}

/** What using a refresh token returned. */
export interface RefreshedToken {
	accessToken: string;
	/** A new refresh token when Google rotated it, which replaces the stored one; `null` otherwise. */
	refreshToken: string | null;
}

/**
 * Why the token endpoint did not give tokens.
 *
 * - `invalid_grant`: the code or refresh token is no longer good (used, expired, revoked, or the PKCE verifier
 *   does not match); only starting over helps.
 * - `rejected`: Google refused for another reason (`error` is Google's code, e.g. `invalid_client`), which an
 *   administrator has to fix.
 * - `unavailable`: Google could not be reached or failed, so trying again later may work.
 * - `malformed`: Google answered success without what the agent needs.
 */
export class GoogleTokenError extends Error {
	override readonly name = "GoogleTokenError";

	constructor(
		readonly kind: "invalid_grant" | "rejected" | "unavailable" | "malformed",
		message: string,
	) {
		super(message);
	}
}

interface TokenResponse {
	access_token?: unknown;
	refresh_token?: unknown;
	scope?: unknown;
	id_token?: unknown;
	error?: unknown;
}

/**
 * Calls Google's token endpoint with the OAuth client of `config`. Neither method retries or caches.
 *
 * Construct one per request with the Worker's {@link GoogleConfig}; tests pass a fake `fetch`.
 */
export class GoogleTokenEndpoint {
	readonly #config: GoogleConfig;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one. */
	constructor(config: GoogleConfig, deps: { fetch?: typeof fetch } = {}) {
		this.#config = config;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Exchanges an authorization code from the consent screen for a refresh token and the account's address.
	 *
	 * @param input `redirectUri` must be the one the consent screen was opened with; `codeVerifier` the PKCE
	 *   verifier whose challenge it was opened with.
	 * @throws {GoogleTokenError} When Google refuses or fails, or answers without a refresh token or an ID token
	 *   for this client with an address.
	 */
	async exchangeCode(input: {
		code: string;
		codeVerifier: string;
		redirectUri: string;
	}): Promise<ExchangedCode> {
		const body = await this.#post({
			grant_type: "authorization_code",
			code: input.code,
			code_verifier: input.codeVerifier,
			redirect_uri: input.redirectUri,
		});
		if (typeof body.refresh_token !== "string" || body.refresh_token === "") {
			throw new GoogleTokenError(
				"malformed",
				"the code exchange returned no refresh_token",
			);
		}
		const email =
			typeof body.id_token === "string"
				? this.#emailOf(body.id_token)
				: null;
		if (email === null) {
			throw new GoogleTokenError(
				"malformed",
				"the code exchange returned no ID token with this client's audience and an email",
			);
		}
		return {
			refreshToken: body.refresh_token,
			scopes: typeof body.scope === "string" ? body.scope : "",
			email,
		};
	}

	/**
	 * Gets a new access token with `refreshToken`.
	 *
	 * @throws {GoogleTokenError} When Google refuses or fails, or answers without an access token.
	 */
	async refresh(refreshToken: string): Promise<RefreshedToken> {
		const body = await this.#post({
			grant_type: "refresh_token",
			refresh_token: refreshToken,
		});
		if (typeof body.access_token !== "string" || body.access_token === "") {
			throw new GoogleTokenError(
				"malformed",
				"the refresh returned no access_token",
			);
		}
		return {
			accessToken: body.access_token,
			refreshToken:
				typeof body.refresh_token === "string" && body.refresh_token !== ""
					? body.refresh_token
					: null,
		};
	}

	async #post(params: Record<string, string>): Promise<TokenResponse> {
		let response: Response;
		try {
			response = await this.#fetch(GOOGLE_TOKEN_URL, {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "application/json",
				},
				body: new URLSearchParams({
					...params,
					client_id: this.#config.clientId,
					client_secret: this.#config.clientSecret,
				}),
			});
		} catch (error) {
			throw new GoogleTokenError(
				"unavailable",
				`the token endpoint could not be called: ${String(error)}`,
			);
		}
		let body: TokenResponse;
		try {
			body = (await response.json()) as TokenResponse;
		} catch {
			throw new GoogleTokenError(
				response.status >= 500 || response.status === 429
					? "unavailable"
					: "malformed",
				`the token endpoint answered ${response.status} without JSON`,
			);
		}
		if (response.ok && typeof body === "object" && body !== null) {
			return body;
		}
		const error =
			typeof body === "object" && body !== null && typeof body.error === "string"
				? body.error
				: "unknown_error";
		if (error === "invalid_grant") {
			throw new GoogleTokenError("invalid_grant", "invalid_grant");
		}
		throw new GoogleTokenError(
			response.status >= 500 || response.status === 429
				? "unavailable"
				: "rejected",
			`the token endpoint answered ${response.status}: ${error}`,
		);
	}

	/**
	 * Reads the address from an ID token. Its signature is not checked: it came straight from the token endpoint
	 * over TLS, which OpenID Connect Core (3.1.3.7) allows to stand in for it. The issuer and audience still are,
	 * so that a token meant for another client is not taken.
	 */
	#emailOf(idToken: string): string | null {
		const payload = decodeBase64Url(idToken.split(".")[1] ?? "");
		if (payload === null) {
			return null;
		}
		let claims: unknown;
		try {
			claims = JSON.parse(new TextDecoder().decode(payload));
		} catch {
			return null;
		}
		if (typeof claims !== "object" || claims === null) {
			return null;
		}
		const { iss, aud, email } = claims as Record<string, unknown>;
		const audiences = Array.isArray(aud) ? aud : [aud];
		if (
			typeof iss !== "string" ||
			!ISSUERS.has(iss) ||
			!audiences.includes(this.#config.clientId) ||
			typeof email !== "string" ||
			email === ""
		) {
			return null;
		}
		return email;
	}
}
