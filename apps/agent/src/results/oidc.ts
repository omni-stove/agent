/** The `iss` of every GitHub Actions OIDC token. */
export const GITHUB_ACTIONS_ISSUER =
	"https://token.actions.githubusercontent.com";

/** Where GitHub publishes the public keys that sign the Actions OIDC tokens. */
export const GITHUB_ACTIONS_JWKS_URL = `${GITHUB_ACTIONS_ISSUER}/.well-known/jwks`;

/** The only owner whose workflows may send results to the agent (the token's `repository_owner`). */
export const RESULT_SENDER_OWNER = "omni-stove";

/** A JSON Web Key Set as served at {@link GITHUB_ACTIONS_JWKS_URL}. */
export interface JsonWebKeySet {
	keys: unknown[];
}

/** Finds the public key a token names in its header's `kid`. */
export interface ActionsKeySource {
	/**
	 * Returns the RS256 verification key with ID `kid`, or `null` if the issuer has no such key.
	 *
	 * @throws If the key set could not be fetched; the caller answers 500 so that the sender retries.
	 */
	key(kid: string): Promise<CryptoKey | null>;
}

/**
 * An {@link ActionsKeySource} that keeps the last key set it fetched and fetches it again only for a `kid` that set
 * does not have (GitHub rotates its keys by publishing the new one first).
 *
 * Hold one per Worker isolate (see {@link githubActionsKeys}) so that the set survives across requests.
 */
export class CachedJwks implements ActionsKeySource {
	readonly #fetchSet: () => Promise<JsonWebKeySet>;
	readonly #now: () => number;
	readonly #refetchAfterMs: number;
	#keys: Map<string, CryptoKey> | null = null;
	#fetchedAt = 0;
	#pending: Promise<Map<string, CryptoKey>> | null = null;

	/**
	 * @param fetchSet Fetches the key set; {@link fetchGitHubActionsJwks} for GitHub's.
	 * @param options `now` Unix epoch milliseconds, defaults to `Date.now`. `refetchAfterMs` is how long after a
	 *   fetch an unknown `kid` is answered from the cached set without fetching again, defaults to 30 seconds.
	 */
	constructor(
		fetchSet: () => Promise<JsonWebKeySet>,
		options: { now?: () => number; refetchAfterMs?: number } = {},
	) {
		this.#fetchSet = fetchSet;
		this.#now = options.now ?? Date.now;
		this.#refetchAfterMs = options.refetchAfterMs ?? 30_000;
	}

	async key(kid: string): Promise<CryptoKey | null> {
		const cached = this.#keys?.get(kid);
		if (cached !== undefined) {
			return cached;
		}
		// Anyone can send a token with a made-up kid; without a pause, each such request would make the Worker
		// fetch GitHub's key set again.
		if (
			this.#keys !== null &&
			this.#now() - this.#fetchedAt < this.#refetchAfterMs
		) {
			return null;
		}
		return (await this.#refresh()).get(kid) ?? null;
	}

	#refresh(): Promise<Map<string, CryptoKey>> {
		if (this.#pending === null) {
			this.#pending = (async () => {
				try {
					const keys = await importKeySet(await this.#fetchSet());
					this.#keys = keys;
					this.#fetchedAt = this.#now();
					return keys;
				} finally {
					this.#pending = null;
				}
			})();
		}
		return this.#pending;
	}
}

/**
 * Fetches GitHub Actions' key set from {@link GITHUB_ACTIONS_JWKS_URL}.
 *
 * @throws If the response is not 2xx or not a key set.
 */
export async function fetchGitHubActionsJwks(): Promise<JsonWebKeySet> {
	const response = await fetch(GITHUB_ACTIONS_JWKS_URL, {
		headers: { Accept: "application/json" },
	});
	if (!response.ok) {
		throw new Error(
			`fetching ${GITHUB_ACTIONS_JWKS_URL} failed with ${response.status}`,
		);
	}
	const body: unknown = await response.json();
	if (!isKeySet(body)) {
		throw new Error(`${GITHUB_ACTIONS_JWKS_URL} did not return a key set`);
	}
	return body;
}

let sharedKeys: CachedJwks | null = null;

/** Returns this isolate's {@link CachedJwks} of GitHub Actions' keys, made on first use. */
export function githubActionsKeys(): CachedJwks {
	sharedKeys ??= new CachedJwks(fetchGitHubActionsJwks);
	return sharedKeys;
}

/** The claims of a verified token that the result webhook goes by. */
export interface ActionsTokenClaims {
	/** `repository`: the repo (owner/name) whose workflow asked for the token. */
	repository: string;
	/** `run_id`, as `github.run_id`. */
	runId: string;
	/** `run_attempt`, which a re-run raises. */
	runAttempt: number;
}

/** What {@link verifyActionsToken} found: the token's claims, or why it is refused. */
export type ActionsTokenVerification =
	| { ok: true; claims: ActionsTokenClaims }
	| { ok: false; error: string };

/**
 * Verifies a GitHub Actions OIDC token sent to the agent: its RS256 signature with the key of its `kid`, `iss`
 * {@link GITHUB_ACTIONS_ISSUER}, `aud` equal to (or, as an array, containing) `audience`, `repository_owner`
 * {@link RESULT_SENDER_OWNER}, `exp` after now and `nbf` (if any) not after now, and that `repository`, `run_id`
 * and `run_attempt` are there.
 *
 * @param input `token` the compact JWT; `audience` the URL the token must be meant for; `keys` where the
 *   signing keys come from; `now` Unix epoch milliseconds, defaults to `Date.now()`.
 * @returns The claims, or an `error` naming what is wrong, for the 401 response.
 * @throws If `keys` throws (the key set could not be fetched).
 */
export async function verifyActionsToken(input: {
	token: string;
	audience: string;
	keys: ActionsKeySource;
	now?: number;
}): Promise<ActionsTokenVerification> {
	const parts = input.token.split(".");
	if (parts.length !== 3) {
		return { ok: false, error: "the token is not a JWT" };
	}
	const [encodedHeader, encodedPayload, encodedSignature] = parts;
	const header = decodeJsonPart(encodedHeader);
	const payload = decodeJsonPart(encodedPayload);
	const signature = decodeBase64Url(encodedSignature);
	if (header === null || payload === null || signature === null) {
		return { ok: false, error: "the token is not a JWT" };
	}
	// Taking the algorithm from the header would let a token pick a weaker one (or "none").
	if (header.alg !== "RS256") {
		return { ok: false, error: "the token is not signed with RS256" };
	}
	if (typeof header.kid !== "string" || header.kid === "") {
		return { ok: false, error: "the token names no key" };
	}
	const key = await input.keys.key(header.kid);
	if (key === null) {
		return { ok: false, error: "the token is signed with an unknown key" };
	}
	const verified = await crypto.subtle.verify(
		"RSASSA-PKCS1-v1_5",
		key,
		signature,
		new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`),
	);
	if (!verified) {
		return { ok: false, error: "the token's signature does not match" };
	}

	if (payload.iss !== GITHUB_ACTIONS_ISSUER) {
		return { ok: false, error: "the token is not from GitHub Actions" };
	}
	const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
	if (!audiences.includes(input.audience)) {
		return { ok: false, error: "the token is not meant for this URL" };
	}
	const now = (input.now ?? Date.now()) / 1000;
	if (typeof payload.exp !== "number" || payload.exp <= now) {
		return { ok: false, error: "the token has expired" };
	}
	if (
		payload.nbf !== undefined &&
		!(typeof payload.nbf === "number" && payload.nbf <= now)
	) {
		return { ok: false, error: "the token is not valid yet" };
	}
	if (payload.repository_owner !== RESULT_SENDER_OWNER) {
		return {
			ok: false,
			error: `the token is not from a repo of ${RESULT_SENDER_OWNER}`,
		};
	}
	const { repository, run_id: runId, run_attempt: runAttempt } = payload;
	if (
		typeof repository !== "string" ||
		!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
		typeof runId !== "string" ||
		!/^[0-9]+$/.test(runId) ||
		typeof runAttempt !== "string" ||
		!/^[1-9][0-9]*$/.test(runAttempt)
	) {
		return { ok: false, error: "the token names no workflow run" };
	}
	return {
		ok: true,
		claims: { repository, runId, runAttempt: Number(runAttempt) },
	};
}

/**
 * Reads the token of an `Authorization: Bearer <token>` header.
 *
 * @param header The header's value as received, `undefined` if absent.
 * @returns The token, or `null` if the header is absent or not a bearer token.
 */
export function bearerToken(header: string | undefined): string | null {
	const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? "");
	return match === null ? null : match[1];
}

async function importKeySet(
	set: JsonWebKeySet,
): Promise<Map<string, CryptoKey>> {
	const keys = new Map<string, CryptoKey>();
	for (const entry of set.keys) {
		if (typeof entry !== "object" || entry === null) {
			continue;
		}
		const jwk = entry as Record<string, unknown>;
		if (
			jwk.kty !== "RSA" ||
			typeof jwk.kid !== "string" ||
			typeof jwk.n !== "string" ||
			typeof jwk.e !== "string"
		) {
			continue;
		}
		try {
			// Only the modulus and exponent are passed: WebCrypto refuses a JWK whose `alg` or `use` it does not
			// expect, and GitHub's carry `x5c` and `x5t` too.
			keys.set(
				jwk.kid,
				await crypto.subtle.importKey(
					"jwk",
					{ kty: "RSA", n: jwk.n, e: jwk.e, ext: true },
					{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
					false,
					["verify"],
				),
			);
		} catch (error) {
			// One malformed key must not keep the tokens signed with the others from being verified.
			console.warn(`skipping key ${jwk.kid} of the key set`, error);
		}
	}
	return keys;
}

function isKeySet(value: unknown): value is JsonWebKeySet {
	return (
		typeof value === "object" &&
		value !== null &&
		"keys" in value &&
		Array.isArray(value.keys)
	);
}

function decodeJsonPart(part: string): Record<string, unknown> | null {
	const bytes = decodeBase64Url(part);
	if (bytes === null) {
		return null;
	}
	try {
		const value: unknown = JSON.parse(
			new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
		);
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function decodeBase64Url(part: string): Uint8Array<ArrayBuffer> | null {
	if (!/^[A-Za-z0-9_-]*$/.test(part)) {
		return null;
	}
	const base64 = part.replaceAll("-", "+").replaceAll("_", "/");
	const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
	try {
		const binary = atob(padded);
		const bytes = new Uint8Array(binary.length);
		for (let index = 0; index < binary.length; index++) {
			bytes[index] = binary.charCodeAt(index);
		}
		return bytes;
	} catch {
		return null;
	}
}
