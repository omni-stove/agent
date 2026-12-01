import type { FreeeConfig } from "./keys";

/** freee's OAuth 2.0 token endpoint, where codes are exchanged and refresh tokens used. */
export const FREEE_TOKEN_URL =
	"https://accounts.secure.freee.co.jp/public_api/token";

/** What the token endpoint gave: freee answers both grants with the same fields. */
export interface FreeeTokens {
	accessToken: string;
	/** A new refresh token. freee's are single-use, so it always replaces the one used. */
	refreshToken: string;
	/** Seconds the access token lasts (freee documents 21600, six hours). */
	expiresIn: number;
	/** The company the token is bound to, when the consent screen asked for one (`prompt=select_company`). */
	companyId: number | null;
}

/**
 * Why the token endpoint did not give tokens.
 *
 * - `invalid_grant`: the code or refresh token is no longer good (used, expired after 90 days, or revoked); only
 *   starting over helps.
 * - `rejected`: freee refused for another reason (`error` is freee's code, e.g. `invalid_client`), which an
 *   administrator has to fix.
 * - `unavailable`: freee could not be reached or failed, so trying again later may work.
 * - `malformed`: freee answered success without what the agent needs.
 */
export class FreeeTokenError extends Error {
	override readonly name = "FreeeTokenError";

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
	expires_in?: unknown;
	company_id?: unknown;
	error?: unknown;
}

/**
 * Calls freee's token endpoint with the app of `config`. Neither method retries or caches.
 *
 * Construct one per request with the Worker's {@link FreeeConfig}; tests pass a fake `fetch`.
 */
export class FreeeTokenEndpoint {
	readonly #config: FreeeConfig;
	readonly #fetch: typeof fetch;

	/** @param deps `fetch` defaults to the global one. */
	constructor(config: FreeeConfig, deps: { fetch?: typeof fetch } = {}) {
		this.#config = config;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
	}

	/**
	 * Exchanges an authorization code from the consent screen for tokens.
	 *
	 * @param input `redirectUri` must be the one the consent screen was opened with.
	 * @throws {FreeeTokenError} When freee refuses or fails, or answers without the tokens.
	 */
	exchangeCode(input: {
		code: string;
		redirectUri: string;
	}): Promise<FreeeTokens> {
		return this.#tokens({
			grant_type: "authorization_code",
			code: input.code,
			redirect_uri: input.redirectUri,
		});
	}

	/**
	 * Gets a new access token and a new refresh token with `refreshToken`, which stops working from then on.
	 *
	 * @throws {FreeeTokenError} When freee refuses or fails, or answers without the tokens.
	 */
	refresh(refreshToken: string): Promise<FreeeTokens> {
		return this.#tokens({
			grant_type: "refresh_token",
			refresh_token: refreshToken,
		});
	}

	async #tokens(params: Record<string, string>): Promise<FreeeTokens> {
		const body = await this.#post(params);
		const accessToken = body.access_token;
		const refreshToken = body.refresh_token;
		const expiresIn = body.expires_in;
		if (
			typeof accessToken !== "string" ||
			accessToken === "" ||
			typeof refreshToken !== "string" ||
			refreshToken === "" ||
			typeof expiresIn !== "number" ||
			!Number.isFinite(expiresIn) ||
			expiresIn <= 0
		) {
			throw new FreeeTokenError(
				"malformed",
				`the ${params.grant_type} grant returned no access_token, refresh_token or expires_in`,
			);
		}
		return {
			accessToken,
			refreshToken,
			expiresIn,
			companyId: companyIdOf(body.company_id),
		};
	}

	async #post(params: Record<string, string>): Promise<TokenResponse> {
		let response: Response;
		try {
			response = await this.#fetch(FREEE_TOKEN_URL, {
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
			throw new FreeeTokenError(
				"unavailable",
				`the token endpoint could not be called: ${String(error)}`,
			);
		}
		let body: TokenResponse;
		try {
			body = (await response.json()) as TokenResponse;
		} catch {
			throw new FreeeTokenError(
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
			typeof body === "object" &&
			body !== null &&
			typeof body.error === "string"
				? body.error
				: "unknown_error";
		if (error === "invalid_grant") {
			throw new FreeeTokenError("invalid_grant", "invalid_grant");
		}
		throw new FreeeTokenError(
			response.status >= 500 || response.status === 429
				? "unavailable"
				: "rejected",
			`the token endpoint answered ${response.status}: ${error}`,
		);
	}
}

// freee documents company_id as a string in the token response; a number is taken as well.
function companyIdOf(value: unknown): number | null {
	const parsed =
		typeof value === "number"
			? value
			: typeof value === "string" && /^\d+$/.test(value)
				? Number(value)
				: Number.NaN;
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
