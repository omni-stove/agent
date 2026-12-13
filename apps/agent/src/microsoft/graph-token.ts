import type { Env } from "../types";

/** The scope of a client-credentials token for Microsoft Graph: the application permissions the app was granted. */
export const GRAPH_SCOPE = "https://graph.microsoft.com/.default";

// A token is renewed this long before Entra ID says it expires, so that a request started just before the expiry
// does not reach Graph with a token that has run out on the way.
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

/** The Entra app of the Teams bot, which calls Graph as itself (client credentials). */
export interface GraphAppConfig {
	/** The app's client ID (`TEAMS_APP_ID`). */
	appId: string;
	/** The app's client secret (`TEAMS_APP_PASSWORD`). */
	appPassword: string;
	/** The tenant the app is registered in and serves (`TEAMS_APP_TENANT_ID`); tokens are issued for it. */
	tenantId: string;
}

/**
 * Reads the Teams bot's Entra app from the env.
 *
 * @returns The app, or `null` when any of `TEAMS_APP_ID`, `TEAMS_APP_PASSWORD` and `TEAMS_APP_TENANT_ID` is unset or
 *   blank.
 */
export function graphAppConfig(
	env: Readonly<Partial<Env>>,
): GraphAppConfig | null {
	const appId = env.TEAMS_APP_ID?.trim() ?? "";
	const appPassword = env.TEAMS_APP_PASSWORD ?? "";
	const tenantId = env.TEAMS_APP_TENANT_ID?.trim() ?? "";
	if (appId === "" || appPassword.trim() === "" || tenantId === "") {
		return null;
	}
	return { appId, appPassword, tenantId };
}

/**
 * Why the token endpoint gave no token.
 *
 * - `rejected`: Entra ID refused the app's credentials or the request (`error` is its code, e.g.
 *   `invalid_client`), which an administrator has to fix.
 * - `unavailable`: Entra ID could not be reached, was rate limited or failed, so trying again later may work.
 * - `malformed`: Entra ID answered success without an access token.
 */
export class GraphTokenError extends Error {
	override readonly name = "GraphTokenError";

	constructor(
		readonly kind: "rejected" | "unavailable" | "malformed",
		message: string,
	) {
		super(message);
	}
}

interface TokenResponse {
	access_token?: unknown;
	expires_in?: unknown;
	error?: unknown;
	error_description?: unknown;
}

/**
 * Gets app-only access tokens for Microsoft Graph from Entra ID's v2.0 token endpoint with the client credentials
 * grant, without the MSAL SDK.
 *
 * A token is kept until shortly before it expires and handed out again; concurrent callers share one request to
 * the endpoint. Keep one instance for as long as the tokens should be reused (a Durable Object's lifetime, or one
 * request).
 *
 * @example
 *   const tokens = new GraphTokenSource(config);
 *   await fetch(url, { headers: { Authorization: `Bearer ${await tokens.token()}` } });
 */
export class GraphTokenSource {
	readonly #config: GraphAppConfig;
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	#cached: { token: string; renewAt: number } | null = null;
	#pending: Promise<string> | null = null;

	/** @param deps `fetch` defaults to the global one and `now` to `Date.now`; tests pass fakes. */
	constructor(
		config: GraphAppConfig,
		deps: { fetch?: typeof fetch; now?: () => number } = {},
	) {
		this.#config = config;
		this.#fetch = deps.fetch ?? ((input, init) => fetch(input, init));
		this.#now = deps.now ?? (() => Date.now());
	}

	/**
	 * Returns an access token for Graph: the kept one while it has not neared its expiry, otherwise a new one.
	 *
	 * @throws {GraphTokenError} When Entra ID refuses or fails, or answers without an access token.
	 */
	async token(): Promise<string> {
		if (this.#cached !== null && this.#now() < this.#cached.renewAt) {
			return this.#cached.token;
		}
		if (this.#pending === null) {
			this.#pending = this.#request().finally(() => {
				this.#pending = null;
			});
		}
		return this.#pending;
	}

	/** Drops the kept token, so the next {@link token} asks for a new one; for when Graph answered 401 to it. */
	invalidate(): void {
		this.#cached = null;
	}

	async #request(): Promise<string> {
		const url = `https://login.microsoftonline.com/${encodeURIComponent(this.#config.tenantId)}/oauth2/v2.0/token`;
		const requestedAt = this.#now();
		let response: Response;
		try {
			response = await this.#fetch(url, {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "application/json",
				},
				body: new URLSearchParams({
					grant_type: "client_credentials",
					client_id: this.#config.appId,
					client_secret: this.#config.appPassword,
					scope: GRAPH_SCOPE,
				}),
			});
		} catch (error) {
			throw new GraphTokenError(
				"unavailable",
				`the token endpoint could not be called: ${String(error)}`,
			);
		}
		const retryable = response.status >= 500 || response.status === 429;
		let body: TokenResponse;
		try {
			body = (await response.json()) as TokenResponse;
		} catch {
			throw new GraphTokenError(
				retryable ? "unavailable" : "malformed",
				`the token endpoint answered ${response.status} without JSON`,
			);
		}
		if (typeof body !== "object" || body === null) {
			throw new GraphTokenError(
				retryable ? "unavailable" : "malformed",
				`the token endpoint answered ${response.status} without an object`,
			);
		}
		if (!response.ok) {
			const error = typeof body.error === "string" ? body.error : "unknown";
			// Entra ID's description carries the AADSTS code that tells which credential is wrong.
			const description =
				typeof body.error_description === "string"
					? `: ${body.error_description.split("\n")[0]}`
					: "";
			throw new GraphTokenError(
				retryable ? "unavailable" : "rejected",
				`the token endpoint answered ${response.status}: ${error}${description}`,
			);
		}
		if (typeof body.access_token !== "string" || body.access_token === "") {
			throw new GraphTokenError(
				"malformed",
				"the token endpoint returned no access_token",
			);
		}
		// v1.0-style answers send `expires_in` as a string.
		const expiresIn = Number(body.expires_in);
		if (Number.isFinite(expiresIn) && expiresIn * 1000 > EXPIRY_MARGIN_MS) {
			this.#cached = {
				token: body.access_token,
				renewAt: requestedAt + expiresIn * 1000 - EXPIRY_MARGIN_MS,
			};
		} else {
			this.#cached = null;
		}
		return body.access_token;
	}
}
