/** The request header Cloudflare Access puts the signed JWT of the signed-in user in. */
export const ACCESS_JWT_HEADER = "Cf-Access-Jwt-Assertion";

/** Seconds a token's `nbf` and `iat` may sit ahead of this Worker's clock, so a skew between Access and here passes. */
const CLOCK_SKEW_SECONDS = 60;

/** How long the team's signing keys are reused before being fetched again. Access rotates them every 6 weeks. */
const KEYS_TTL_MS = 60 * 60 * 1000;

/**
 * How soon after the last fetch a token with an unknown `kid` may fetch the keys again. Without it, a stream of
 * tokens with made-up `kid`s would make every request fetch the certs endpoint.
 */
const REFETCH_INTERVAL_MS = 60 * 1000;

/** What a token must match: the Access team it was issued by and the Access application it was issued for. */
export interface AccessConfig {
	/** The team's host, such as `example.cloudflareaccess.com`. The token's `iss` must be `https://<teamDomain>`. */
	teamDomain: string;
	/** The Access application's Audience (AUD) tag, which must be in the token's `aud`. */
	audience: string;
}

/** Why a token was refused, written to the log only, so the response does not tell a caller what to fix. */
export type AccessVerdict =
	| { ok: true; email: string | null }
	| { ok: false; reason: string };

/** Thrown when the team's signing keys cannot be fetched, so the caller can answer 503 rather than 403. */
export class AccessKeysUnavailableError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "AccessKeysUnavailableError";
	}
}

/**
 * Builds the config from the Worker's variables, or returns null when either is missing or the team domain is not a
 * host name, in which case every request is refused.
 *
 * @param teamDomain `ACCESS_TEAM_DOMAIN`; a leading `https://` and a trailing `/` are accepted and dropped.
 * @param audience `ACCESS_AUD`, the Access application's Audience tag.
 */
export function accessConfig(
	teamDomain: string | undefined,
	audience: string | undefined,
): AccessConfig | null {
	const host = (teamDomain ?? "")
		.trim()
		.toLowerCase()
		.replace(/^https:\/\//, "")
		.replace(/\/+$/, "");
	const aud = (audience ?? "").trim();
	if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || aud === "") return null;
	return { teamDomain: host, audience: aud };
}

interface CachedKeys {
	keys: Map<string, CryptoKey>;
	fetchedAt: number;
}

/**
 * The public keys an Access team signs its JWTs with, fetched from `https://<team>/cdn-cgi/access/certs` and kept in
 * memory per team. A `kid` not in the cache refetches the keys, at most once per {@link REFETCH_INTERVAL_MS}, so a
 * rotation is picked up without waiting for the TTL.
 *
 * One instance lives for the isolate in `index.ts`; tests pass their own `fetch` and clock.
 */
export class AccessKeys {
	readonly #fetch: typeof fetch;
	readonly #now: () => number;
	readonly #cache = new Map<string, CachedKeys>();

	constructor(
		fetcher: typeof fetch = (input, init) => fetch(input, init),
		now: () => number = Date.now,
	) {
		this.#fetch = fetcher;
		this.#now = now;
	}

	/**
	 * Returns the key with this `kid` for the team, or null when the team does not publish one.
	 *
	 * @throws AccessKeysUnavailableError when the certs endpoint cannot be fetched or does not answer a key set.
	 */
	async key(teamDomain: string, kid: string): Promise<CryptoKey | null> {
		const now = this.#now();
		let cached = this.#cache.get(teamDomain);
		const stale = !cached || now - cached.fetchedAt >= KEYS_TTL_MS;
		const unknownAndMayRefetch =
			cached !== undefined &&
			!cached.keys.has(kid) &&
			now - cached.fetchedAt >= REFETCH_INTERVAL_MS;
		if (stale || unknownAndMayRefetch) {
			cached = { keys: await this.#load(teamDomain), fetchedAt: now };
			this.#cache.set(teamDomain, cached);
		}
		return cached?.keys.get(kid) ?? null;
	}

	async #load(teamDomain: string): Promise<Map<string, CryptoKey>> {
		const url = `https://${teamDomain}/cdn-cgi/access/certs`;
		let body: unknown;
		try {
			const response = await this.#fetch(url);
			if (!response.ok) {
				throw new Error(`${url} answered ${response.status}`);
			}
			body = await response.json();
		} catch (error) {
			const message = `Could not fetch the Access signing keys from ${url}`;
			throw new AccessKeysUnavailableError(message, { cause: error });
		}
		const jwks =
			typeof body === "object" && body !== null && "keys" in body
				? (body as { keys: unknown }).keys
				: null;
		if (!Array.isArray(jwks)) {
			throw new AccessKeysUnavailableError(`${url} did not answer a key set`);
		}
		const keys = new Map<string, CryptoKey>();
		for (const jwk of jwks as (JsonWebKey & { kid?: unknown })[]) {
			if (typeof jwk !== "object" || jwk === null) continue;
			const kid = jwk.kid;
			if (typeof kid !== "string" || jwk.kty !== "RSA") continue;
			try {
				const key = await crypto.subtle.importKey(
					"jwk",
					{ kty: jwk.kty, n: jwk.n, e: jwk.e },
					{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
					false,
					["verify"],
				);
				keys.set(kid, key);
			} catch (error) {
				console.warn(
					`Skipped an Access key that would not import: ${kid}`,
					error,
				);
			}
		}
		return keys;
	}
}

/**
 * Checks an Access JWT: an RS256 signature by one of the team's keys, `iss` equal to the team, the application's
 * Audience tag in `aud`, and a current `exp` (and `nbf`, when present).
 *
 * @param token The value of the {@link ACCESS_JWT_HEADER} header, or null when the request has none.
 * @param nowSeconds The current time in seconds since the epoch.
 * @returns Whether the token passes and, if so, the signed-in user's email; otherwise the reason, for the log.
 * @throws AccessKeysUnavailableError when the team's keys cannot be fetched.
 */
export async function verifyAccessJwt(
	token: string | null,
	config: AccessConfig,
	keys: AccessKeys,
	nowSeconds: number,
): Promise<AccessVerdict> {
	if (!token) return { ok: false, reason: "no Access JWT" };
	const parts = token.split(".");
	if (parts.length !== 3) return { ok: false, reason: "malformed JWT" };
	const [encodedHeader, encodedPayload, encodedSignature] = parts;
	if (
		encodedHeader === undefined ||
		encodedPayload === undefined ||
		encodedSignature === undefined
	) {
		return { ok: false, reason: "malformed JWT" };
	}

	const header = decodeJson(encodedHeader);
	const payload = decodeJson(encodedPayload);
	const signature = decodeBase64Url(encodedSignature);
	if (!header || !payload || !signature) {
		return { ok: false, reason: "malformed JWT" };
	}
	// The algorithm is pinned rather than read from the header, so a token cannot pick `none` or HS256.
	if (header.alg !== "RS256") {
		return { ok: false, reason: `unexpected alg ${String(header.alg)}` };
	}
	if (typeof header.kid !== "string" || header.kid === "") {
		return { ok: false, reason: "no kid" };
	}

	const key = await keys.key(config.teamDomain, header.kid);
	if (!key) return { ok: false, reason: `unknown kid ${header.kid}` };
	const signed = new TextEncoder().encode(
		`${encodedHeader}.${encodedPayload}`,
	);
	const valid = await crypto.subtle.verify(
		"RSASSA-PKCS1-v1_5",
		key,
		signature,
		signed,
	);
	if (!valid) return { ok: false, reason: "bad signature" };

	if (payload.iss !== `https://${config.teamDomain}`) {
		return { ok: false, reason: `unexpected iss ${String(payload.iss)}` };
	}
	const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
	if (!audiences.includes(config.audience)) {
		return { ok: false, reason: "unexpected aud" };
	}
	if (typeof payload.exp !== "number" || payload.exp <= nowSeconds) {
		return { ok: false, reason: "expired" };
	}
	const notBefore = payload.nbf ?? 0;
	if (
		typeof notBefore !== "number" ||
		notBefore > nowSeconds + CLOCK_SKEW_SECONDS
	) {
		return { ok: false, reason: "not yet valid" };
	}
	return {
		ok: true,
		email: typeof payload.email === "string" ? payload.email : null,
	};
}

function decodeJson(encoded: string): Record<string, unknown> | null {
	const bytes = decodeBase64Url(encoded);
	if (!bytes) return null;
	try {
		const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
		if (typeof value !== "object" || value === null || Array.isArray(value)) {
			return null;
		}
		return value as Record<string, unknown>;
	} catch {
		return null;
	}
}

function decodeBase64Url(encoded: string): Uint8Array<ArrayBuffer> | null {
	if (!/^[A-Za-z0-9_-]*$/.test(encoded)) return null;
	const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
	try {
		const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return bytes;
	} catch {
		return null;
	}
}
