import { decodeBase64Url } from "../google/keys";
import type { MicrosoftMailConfig } from "./mail-keys";

// `common` signs in both work or school accounts of any tenant and personal Microsoft accounts.
const AUTHORITY = "https://login.microsoftonline.com/common";

/** Entra ID's consent screen. */
export const MICROSOFT_AUTHORIZE_URL = `${AUTHORITY}/oauth2/v2.0/authorize`;

/** Entra ID's v2.0 token endpoint, where codes are exchanged and refresh tokens used. */
export const MICROSOFT_TOKEN_URL = `${AUTHORITY}/oauth2/v2.0/token`;

/** The delegated Graph permission that reads the mailbox and saves drafts in it. */
export const MAIL_READ_WRITE_SCOPE = "Mail.ReadWrite";

/**
 * The scopes asked for: a refresh token (`offline_access`), the account's address (`User.Read`, read from `/me`),
 * and reading mail and saving drafts (`Mail.ReadWrite`). `openid` is there only because Entra ID returns no ID token,
 * which carries the tenant (`tid`), without it.
 */
export const MICROSOFT_MAIL_SCOPES = [
	"openid",
	"offline_access",
	"User.Read",
	MAIL_READ_WRITE_SCOPE,
];

// AADSTS65001: neither the user nor an administrator has consented. AADSTS90094 and AADSTS90095: the tenant lets only
// administrators consent (the latter with its admin consent workflow on).
const ADMIN_CONSENT_CODES = new Set([65001, 90094, 90095]);

/** What the token endpoint gave for a code or a refresh token. */
export interface MicrosoftTokens {
	accessToken: string;
	/**
	 * A new refresh token, which replaces the one used. Entra ID sends one with every grant that asks for
	 * `offline_access`; `null` if it did not.
	 */
	refreshToken: string | null;
	/** Seconds the access token lasts. */
	expiresIn: number;
	/** The scopes granted, space-separated as Entra ID sent them. */
	scopes: string;
}

/** What exchanging an authorization code returned. */
export interface ExchangedMicrosoftCode extends MicrosoftTokens {
	refreshToken: string;
	/** The Entra tenant the account belongs to (`tid` of the ID token); personal accounts share one. */
	tenantId: string;
}

/**
 * Why the token endpoint did not give tokens.
 *
 * - `invalid_grant`: the code or refresh token is no longer good (used, expired, revoked, or the PKCE verifier does
 *   not match); only starting over helps.
 * - `admin_consent_required`: the tenant needs an administrator to consent to the app (`consent_required`,
 *   AADSTS65001, AADSTS90094, AADSTS90095).
 * - `interaction_required`: the user has to sign in again (e.g. a Conditional Access policy or MFA asks for it).
 * - `rejected`: Entra ID refused for another reason (`error` is its code, e.g. `invalid_client`), which an
 *   administrator has to fix.
 * - `unavailable`: Entra ID could not be reached, was rate limited or failed, so trying again later may work.
 * - `malformed`: Entra ID answered success without what the agent needs.
 */
export class MicrosoftTokenError extends Error {
	override readonly name = "MicrosoftTokenError";

	constructor(
		readonly kind:
			| "invalid_grant"
			| "admin_consent_required"
			| "interaction_required"
			| "rejected"
			| "unavailable"
			| "malformed",
		message: string,
	) {
		super(message);
	}
}

/**
 * Tells whether an OAuth error Entra ID sent (to the callback, or from the token endpoint) means that an administrator
 * of the user's tenant has to consent to the app before the user can link.
 *
 * @param error The `error` code, e.g. `consent_required` or `access_denied`.
 * @param description The `error_description`, which carries the AADSTS codes.
 * @param codes The `error_codes` of a token endpoint's answer, when it sent them.
 */
export function needsAdminConsent(
	error: string,
	description: string,
	codes: readonly number[] = [],
): boolean {
	if (error === "consent_required") {
		return true;
	}
	const found = [...aadstsCodes(description), ...codes];
	return found.some((code) => ADMIN_CONSENT_CODES.has(code));
}

function aadstsCodes(description: string): number[] {
	const matches = description.matchAll(/AADSTS(\d+)/g);
	return Array.from(matches, (match) => Number(match[1]));
}

function errorCodes(value: unknown): number[] {
	return Array.isArray(value)
		? value.filter((code): code is number => Number.isInteger(code))
		: [];
}

interface TokenResponse {
	access_token?: unknown;
	refresh_token?: unknown;
	expires_in?: unknown;
	scope?: unknown;
	id_token?: unknown;
	error?: unknown;
	error_description?: unknown;
	error_codes?: unknown;
}

/**
 * Calls Entra ID's token endpoint with the Entra app of `config`, for delegated Graph tokens of the user who
 * consented. Neither method retries or caches.
 *
 * Construct one per request with the Worker's {@link MicrosoftMailConfig}; tests pass a fake `fetch`.
 */
export class MicrosoftTokenEndpoint {
	readonly #config: MicrosoftMailConfig;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one. */
	constructor(
		config: MicrosoftMailConfig,
		deps: { fetch?: typeof fetch } = {},
	) {
		this.#config = config;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Exchanges an authorization code from the consent screen for tokens, and reads the tenant from the ID token.
	 *
	 * @param input `redirectUri` must be the one the consent screen was opened with, and `codeVerifier` the PKCE
	 *   verifier whose challenge it was opened with.
	 * @throws {MicrosoftTokenError} When Entra ID refuses or fails, or answers without a refresh token or an ID token
	 *   for this app with a tenant.
	 */
	async exchangeCode(input: {
		code: string;
		codeVerifier: string;
		redirectUri: string;
	}): Promise<ExchangedMicrosoftCode> {
		const body = await this.#post({
			grant_type: "authorization_code",
			code: input.code,
			redirect_uri: input.redirectUri,
			code_verifier: input.codeVerifier,
			scope: MICROSOFT_MAIL_SCOPES.join(" "),
		});
		const tokens = this.#tokens(body, "authorization_code");
		if (tokens.refreshToken === null) {
			throw new MicrosoftTokenError(
				"malformed",
				"the authorization_code grant returned no refresh_token",
			);
		}
		const tenantId =
			typeof body.id_token === "string" ? this.#tenantOf(body.id_token) : null;
		if (tenantId === null) {
			throw new MicrosoftTokenError(
				"malformed",
				"the code exchange returned no ID token with this client's audience and a tenant",
			);
		}
		return { ...tokens, refreshToken: tokens.refreshToken, tenantId };
	}

	/**
	 * Gets a new access token, and a new refresh token that replaces `refreshToken`, with `refreshToken`.
	 *
	 * @throws {MicrosoftTokenError} When Entra ID refuses or fails, or answers without an access token.
	 */
	async refresh(refreshToken: string): Promise<MicrosoftTokens> {
		const body = await this.#post({
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			scope: MICROSOFT_MAIL_SCOPES.join(" "),
		});
		return this.#tokens(body, "refresh_token");
	}

	#tokens(body: TokenResponse, grant: string): MicrosoftTokens {
		const accessToken = body.access_token;
		// v1.0-style answers send `expires_in` as a string.
		const expiresIn = Number(body.expires_in);
		if (
			typeof accessToken !== "string" ||
			accessToken === "" ||
			!Number.isFinite(expiresIn) ||
			expiresIn <= 0
		) {
			throw new MicrosoftTokenError(
				"malformed",
				`the ${grant} grant returned no access_token or expires_in`,
			);
		}
		return {
			accessToken,
			refreshToken:
				typeof body.refresh_token === "string" && body.refresh_token !== ""
					? body.refresh_token
					: null,
			expiresIn,
			scopes: typeof body.scope === "string" ? body.scope : "",
		};
	}

	async #post(params: Record<string, string>): Promise<TokenResponse> {
		let response: Response;
		try {
			response = await this.#fetch(MICROSOFT_TOKEN_URL, {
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
			throw new MicrosoftTokenError(
				"unavailable",
				`the token endpoint could not be called: ${String(error)}`,
			);
		}
		const retryable = response.status >= 500 || response.status === 429;
		let body: TokenResponse;
		try {
			body = (await response.json()) as TokenResponse;
		} catch {
			throw new MicrosoftTokenError(
				retryable ? "unavailable" : "malformed",
				`the token endpoint answered ${response.status} without JSON`,
			);
		}
		if (typeof body !== "object" || body === null) {
			throw new MicrosoftTokenError(
				retryable ? "unavailable" : "malformed",
				`the token endpoint answered ${response.status} without an object`,
			);
		}
		if (response.ok) {
			return body;
		}
		const error = typeof body.error === "string" ? body.error : "unknown_error";
		const description =
			typeof body.error_description === "string" ? body.error_description : "";
		const codes = errorCodes(body.error_codes);
		// The description's first line carries the AADSTS code and says what is wrong, without the user's data.
		const message = `the token endpoint answered ${response.status}: ${error}${description === "" ? "" : `: ${description.split("\n")[0]}`}`;
		if (needsAdminConsent(error, description, codes)) {
			throw new MicrosoftTokenError("admin_consent_required", message);
		}
		if (error === "invalid_grant") {
			throw new MicrosoftTokenError("invalid_grant", message);
		}
		if (error === "interaction_required") {
			throw new MicrosoftTokenError("interaction_required", message);
		}
		throw new MicrosoftTokenError(
			retryable ? "unavailable" : "rejected",
			message,
		);
	}

	/**
	 * Reads the tenant from an ID token. Its signature is not checked: it came straight from the token endpoint over
	 * TLS, which OpenID Connect Core (3.1.3.7) allows to stand in for it. The issuer and audience still are, so that a
	 * token meant for another client is not taken.
	 */
	#tenantOf(idToken: string): string | null {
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
		const { iss, aud, tid } = claims as Record<string, unknown>;
		const audiences = Array.isArray(aud) ? aud : [aud];
		if (
			typeof tid !== "string" ||
			!/^[0-9a-f-]{36}$/i.test(tid) ||
			iss !== `https://login.microsoftonline.com/${tid}/v2.0` ||
			!audiences.includes(this.#config.clientId)
		) {
			return null;
		}
		return tid.toLowerCase();
	}
}
